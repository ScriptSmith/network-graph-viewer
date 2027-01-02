import { useId, useLayoutEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import type { Dataset, Graph, GraphDoc, GraphStyle, LabelMode, Mapping } from "../types";
import { styleColumn } from "../types";
import {
  layoutDefinition,
  layoutWeights,
  LAYOUTS,
  type LayoutId,
  type LayoutParams,
  type ParamValue,
} from "../lib/layouts";
import type { ChainStepResult, FilterStep } from "../lib/filter";
import type { RendererId } from "../render";
import type { EditTarget } from "../lib/edit";
import type { ProjectionSide } from "../lib/project";
import { ACCEPTED_EXTENSIONS } from "../lib/parse";
import { edgeStyleColumns, hasColumn, nodeLabels } from "../lib/doc";
import { counted } from "../lib/format";
import { WeightMergeSelect } from "./WeightMergeSelect";
import type { MetricOptions } from "../lib/metrics";
import type { MetricRun, RunWatch } from "../lib/metrics/runner";
import { exportAs, TEXT_EXTENSIONS, type ExportFormat, type ExportInput } from "../lib/io";
import { BipartiteProjection } from "./BipartiteProjection";
import { ComputePanel } from "./ComputePanel";
import { CopyMethods } from "./CopyMethods";
import { ScriptPanel, type ScriptRunRequest } from "./ScriptPanel";
import { GistLoad } from "./GistLoad";
import { UrlLoad } from "./UrlLoad";
import { SharePanel } from "./SharePanel";
import { tabIds, type SidebarTab } from "../lib/sidebarTabs";
import { SidebarTabs } from "./SidebarTabs";
import { FilterChain } from "./FilterChain";
import { PalettePicker } from "./PalettePicker";
import { SampleList } from "./SampleList";
import { EdgeStyleSection, NodeStyleSection } from "./StyleSection";
import type { SampleNetwork } from "../samples";

interface SidebarProps {
  tab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  /** Whether the tabs are icons alone. */
  compact: boolean;
  onCompactChange: (compact: boolean) => void;
  tables: symbol;
  dataset: Dataset | null;
  edgeTableIndex: number;
  nodeTableIndex: number | null;
  doc: GraphDoc | null;
  style: GraphStyle;
  chain: FilterStep[];
  chainResults: ChainStepResult[];
  graph: Graph | null;
  /** Color maps in force, overrides included, for the type editors. */
  colors: Map<string, string>;
  edgeColors: Map<string, string>;
  selectedId: string | null;
  showIsolated: boolean;
  /** Whether the sidebar is on screen; it is hidden with CSS, never unmounted. */
  visible: boolean;
  layout: LayoutId;
  layoutParams: LayoutParams;
  preventOverlap: boolean;
  labelMode: LabelMode;
  /** The Style step's "apply to" scopes, held by the app (see StyleSection). */
  nodeStyleScope: string | null;
  edgeStyleScope: string | null;
  onNodeStyleScopeChange: (scope: string | null) => void;
  onEdgeStyleScopeChange: (scope: string | null) => void;
  onFile: (file: File) => void;
  /** The live source's own controls, when the graph came out of one. */
  sourcePanel?: ReactNode;
  /** New rows under the same setup: the update-data flow. */
  onUpdateFile: (file: File) => void;
  /** A table with a row for each node, to lay over the nodes there are. */
  onAttributeFile: (file: File) => void;
  /** Whether that is on offer, which it is not while another file is being opened. */
  canUpdate: boolean;
  onSample: (network: SampleNetwork) => void;
  onClear: () => void;
  onTableChange: (edgeIndex: number, nodeIndex: number | null) => void;
  onMappingChange: (patch: Partial<Mapping>) => void;
  onDirectedChange: (directed: boolean) => void;
  onProject: (keep: ProjectionSide) => void;
  onStyleChange: (patch: Partial<GraphStyle>) => void;
  onChainChange: (chain: FilterStep[]) => void;
  onShowIsolatedChange: (show: boolean) => void;
  onCompute: (metrics: string[], options: MetricOptions, watch?: RunWatch) => Promise<MetricRun>;
  onClearComputed: () => void;
  onShowColumns: (target: EditTarget) => void;
  onScript: (request: ScriptRunRequest) => Promise<string>;
  onLayoutChange: (layout: LayoutId) => void;
  onLayoutParamChange: (key: string, value: ParamValue) => void;
  onPreventOverlapChange: (value: boolean) => void;
  /** Whether the layout simulation is moving, held, or done. */
  layoutActivity: "idle" | "running" | "paused";
  onLayoutPause: () => void;
  onSeparate: () => void;
  onTidyLabels: () => void;
  onLabelModeChange: (mode: LabelMode) => void;
  onExportImage: () => void;
  /** Which painter is live, for the offers that depend on it. */
  renderer: RendererId;
  onExportData: (format: ExportFormat) => void;
  onExportHtml: () => void;
  onGist: (reference: string) => void;
  /** Open a link: CSV and Parquet as a source, JSON as a document. */
  onOpenUrl: (url: string) => void;
  /** False when another graph has been opened since the save was asked for. */
  onGistSaved: (id: string) => boolean;
  gistId: string | null;
  buildLink: () => Promise<string | null>;
  /** Set only when embedded, where links must name the app and not the host page. */
  appUrl?: string;
  /** Inside a host, which drops the product title and the file-loading step. */
  embedded?: boolean;
  /** Whether saved filter steps, scripts and a gist token are for later visits as well. */
  remember: boolean;
  exportInput: () => ExportInput | null;
  /** Waits for the rankings the picture goes by; false if there is no going on. */
  onceRanked: () => Promise<boolean>;
}

// The browse dialog offers everything `handleFile` can open, tabular and
// graph formats alike, so the picker is not narrower than a drop would be.
const ACCEPT = Array.from(new Set([...ACCEPTED_EXTENSIONS, ...TEXT_EXTENSIONS])).join(",");

// The update path has its own input so picking a file cannot be mistaken for
// replacing one: same accept list, different meaning on arrival.
const ExportRow = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="export-row" role="group" aria-label={label}>
    <span className="field-label">{label}</span>
    <div className="btn-row">{children}</div>
  </div>
);

export function Sidebar({
  tab,
  onTabChange,
  compact,
  onCompactChange,
  tables,
  dataset,
  edgeTableIndex,
  nodeTableIndex,
  doc,
  style,
  chain,
  chainResults,
  graph,
  colors,
  edgeColors,
  selectedId,
  showIsolated,
  visible,
  layout,
  layoutParams,
  preventOverlap,
  labelMode,
  nodeStyleScope,
  edgeStyleScope,
  onNodeStyleScopeChange,
  onEdgeStyleScopeChange,
  onFile,
  sourcePanel,
  canUpdate,
  onUpdateFile,
  onAttributeFile,
  onSample,
  onClear,
  onTableChange,
  onMappingChange,
  onDirectedChange,
  onProject,
  onStyleChange,
  onChainChange,
  onShowIsolatedChange,
  onCompute,
  onClearComputed,
  onShowColumns,
  onScript,
  onLayoutChange,
  onLayoutParamChange,
  onPreventOverlapChange,
  layoutActivity,
  onLayoutPause,
  onSeparate,
  onTidyLabels,
  onLabelModeChange,
  onExportImage,
  renderer,
  onExportData,
  onExportHtml,
  onGist,
  onOpenUrl,
  onGistSaved,
  gistId,
  buildLink,
  appUrl,
  embedded = false,
  remember,
  exportInput,
  onceRanked,
}: SidebarProps) {
  const id = useId();
  const paneRef = useRef<HTMLDivElement>(null);
  // Each has its own length, and where one was left says nothing of another.
  useLayoutEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [tab]);
  /** They all stay on the page, so a half-written script is still there later. */
  const panel = (name: SidebarTab) => ({
    className: "step",
    role: "tabpanel",
    id: tabIds(id, name).panel,
    "aria-labelledby": tabIds(id, name).tab,
    hidden: doc !== null && tab !== name,
  });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const attributesInputRef = useRef<HTMLInputElement>(null);
  const updateInputRef = useRef<HTMLInputElement>(null);

  // These two lists survive here for the Layout step's column parameters; the
  // Style step's own lists live with the style sections now.
  const edgeColumns = useMemo(() => (doc ? edgeStyleColumns(doc) : []), [doc]);
  // Whether how they combine is a question at all for the graph on screen.
  const repeatedRows = graph !== null && graph.rows.length > graph.links.length;
  const nodeTableColumns = useMemo(
    () => (doc ? doc.nodes.columns.filter((c) => c.name !== doc.nodeIdColumn) : []),
    [doc],
  );

  const pickFile = () => fileInputRef.current?.click();

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) onFile(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const updateButton = (
    <button
      type="button"
      className="btn"
      onClick={() => updateInputRef.current?.click()}
      title="Load new rows. Filters, style, layout and edits are kept."
    >
      Update data
    </button>
  );

  const attributesButton = (
    <div className="btn-row">
      <button
        type="button"
        className="btn"
        onClick={() => attributesInputRef.current?.click()}
        title="From a table with one row per node"
      >
        Add node attributes…
      </button>
    </div>
  );

  const activeFilterCount = chain.filter((s) => s.enabled).length;
  const multiTable = (dataset?.tables.length ?? 0) > 1;
  // A workspace, a link and a graph file leave no dataset, only the document.
  const fileName = dataset?.fileName ?? doc?.name;

  return (
    <aside className="sidebar">
      {doc && (
        <SidebarTabs
          id={id}
          shown={tab}
          onShow={onTabChange}
          compact={compact}
          onCompactChange={onCompactChange}
          filters={activeFilterCount}
        />
      )}
      <div ref={paneRef} className="side-pane">
        <section {...panel("data")}>
          {/* Embedded, the data came from the kernel, and there is no file to choose. */}
          {!embedded && (
            <div className="step-part">
              <input
                ref={fileInputRef}
                className="visually-hidden"
                type="file"
                accept={ACCEPT}
                onChange={(e) => handleFiles(e.target.files)}
                aria-label="Open a file"
              />
              {doc && canUpdate && (
                <input
                  ref={updateInputRef}
                  className="visually-hidden"
                  type="file"
                  accept={ACCEPT}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onUpdateFile(file);
                    if (updateInputRef.current) updateInputRef.current.value = "";
                  }}
                  aria-label="Update the data from a file"
                />
              )}
              {doc && (
                <input
                  ref={attributesInputRef}
                  className="visually-hidden"
                  type="file"
                  accept={ACCEPTED_EXTENSIONS.join(",")}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onAttributeFile(file);
                    if (attributesInputRef.current) attributesInputRef.current.value = "";
                  }}
                  aria-label="Add node attributes from a file"
                />
              )}
              <div className="step-body">
                {sourcePanel}
                {sourcePanel && doc ? (
                  <>
                    <div className="btn-row">
                      {canUpdate && updateButton}
                      <button type="button" className="btn btn-quiet" onClick={onClear}>
                        Close
                      </button>
                    </div>
                    {attributesButton}
                  </>
                ) : doc ? (
                  <>
                    <div className="file-chip" title={fileName}>
                      <span className="file-name">{fileName}</span>
                      <span className="file-meta">
                        {counted(doc.edges.rows.length, "row")},{" "}
                        {counted(doc.nodes.rows.length, "node")}
                      </span>
                    </div>
                    {dataset && multiTable && (
                      <>
                        <label className="field field-inline">
                          <span className="field-label">Edges sheet</span>
                          <select
                            className="control"
                            value={edgeTableIndex}
                            onChange={(e) => onTableChange(Number(e.target.value), nodeTableIndex)}
                          >
                            {dataset.tables.map((t, i) => (
                              <option key={t.name} value={i}>
                                {t.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="field field-inline">
                          <span className="field-label">Nodes sheet</span>
                          <select
                            className="control"
                            value={nodeTableIndex ?? ""}
                            onChange={(e) =>
                              onTableChange(
                                edgeTableIndex,
                                e.target.value === "" ? null : Number(e.target.value),
                              )
                            }
                          >
                            <option value="">None</option>
                            {dataset.tables.map((t, i) =>
                              i === edgeTableIndex ? null : (
                                <option key={t.name} value={i}>
                                  {t.name}
                                </option>
                              ),
                            )}
                          </select>
                        </label>
                      </>
                    )}
                    <div className="btn-row">
                      {updateButton}
                      <button
                        type="button"
                        className="btn"
                        onClick={pickFile}
                        title="Open another file. Filters, style, layout and edits are discarded."
                      >
                        Replace file
                      </button>
                      <button type="button" className="btn btn-quiet" onClick={onClear}>
                        Close
                      </button>
                    </div>
                    <p className="note touch-only">
                      Update data keeps filters, style, layout and edits. Replace file discards
                      them.
                    </p>
                    {attributesButton}
                    {/* The ways in that are not a file, folded away once something
                    is open: they replace what is on screen, so they should be
                    a deliberate reach rather than furniture. */}
                    <details className="load-other">
                      <summary>Open another</summary>
                      <div className="load-other-body">
                        <div className="field">
                          <span className="field-label">Samples</span>
                          <SampleList onPick={onSample} />
                        </div>
                        <div className="field">
                          <span className="field-label">GitHub gist</span>
                          <GistLoad onLoad={onGist} />
                        </div>
                        <div className="field">
                          <span className="field-label">File URL</span>
                          <UrlLoad onOpen={onOpenUrl} />
                        </div>
                      </div>
                    </details>
                  </>
                ) : null}
              </div>
            </div>
          )}

          {doc && (
            <div className="step-part">
              {!embedded && <h2 className="step-head">Columns</h2>}
              <div className="step-body">
                {doc ? (
                  <>
                    <label className="field field-inline">
                      <span className="field-label">Source</span>
                      <select
                        className="control"
                        value={doc.mapping.source}
                        onChange={(e) => onMappingChange({ source: e.target.value })}
                      >
                        {doc.edges.columns.map((c) => (
                          <option key={c.name}>{c.name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="field field-inline">
                      <span className="field-label">Target</span>
                      <select
                        className="control"
                        value={doc.mapping.target}
                        onChange={(e) => onMappingChange({ target: e.target.value })}
                      >
                        {doc.edges.columns.map((c) => (
                          <option key={c.name}>{c.name}</option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="btn btn-quiet swap"
                      onClick={() =>
                        onMappingChange({ source: doc.mapping.target, target: doc.mapping.source })
                      }
                      title="Swap source and target"
                    >
                      Swap
                    </button>
                    {doc.mapping.source === doc.mapping.target && (
                      <p className="warn">
                        Source and target are the same column, so every edge is a self-loop and gets
                        skipped.
                      </p>
                    )}
                    <label className="check-item" title="Affects arrowheads, measures and exports">
                      <input
                        type="checkbox"
                        checked={!doc.undirected}
                        onChange={(e) => onDirectedChange(e.target.checked)}
                      />
                      <span className="check-name">Directed</span>
                    </label>
                    <label className="check-item">
                      <input
                        type="checkbox"
                        checked={showIsolated}
                        onChange={(e) => onShowIsolatedChange(e.target.checked)}
                      />
                      <span className="check-name">Show isolated nodes</span>
                    </label>
                    {graph && graph.skippedRows > 0 && (
                      <p className="note">
                        {counted(graph.skippedRows, "row")} skipped (empty endpoint or self-loop).
                      </p>
                    )}
                    <BipartiteProjection
                      doc={doc}
                      labelColumn={styleColumn(style.nodeLabel)}
                      onProject={onProject}
                    />
                  </>
                ) : null}
              </div>
            </div>
          )}
        </section>

        {doc && (
          <>
            <section {...panel("filters")}>
              <div className="step-body">
                {doc ? (
                  <FilterChain
                    doc={doc}
                    chain={chain}
                    results={chainResults}
                    selectedId={selectedId}
                    labels={nodeLabels(doc, styleColumn(style.nodeLabel))}
                    showIsolated={showIsolated}
                    active={visible && tab === "filters"}
                    remember={remember}
                    onChange={onChainChange}
                  />
                ) : null}
              </div>
            </section>

            <section {...panel("style")}>
              <div className="step-body">
                {doc ? (
                  <>
                    <NodeStyleSection
                      doc={doc}
                      style={style}
                      colors={colors}
                      labelMode={labelMode}
                      chosenScope={nodeStyleScope}
                      onScopeChange={onNodeStyleScopeChange}
                      onStyleChange={onStyleChange}
                      onMappingChange={onMappingChange}
                      onLabelModeChange={onLabelModeChange}
                    />
                    <EdgeStyleSection
                      doc={doc}
                      repeatedRows={repeatedRows}
                      style={style}
                      edgeColors={edgeColors}
                      chosenScope={edgeStyleScope}
                      onScopeChange={onEdgeStyleScopeChange}
                      onStyleChange={onStyleChange}
                      onMappingChange={onMappingChange}
                    />
                    <div className="style-group">
                      <h3 className="style-group-head">Palettes</h3>
                      <PalettePicker style={style} onStyleChange={onStyleChange} />
                    </div>
                  </>
                ) : null}
              </div>
            </section>

            <section {...panel("layout")}>
              <div className="step-body">
                <div className="radio-list" role="radiogroup" aria-label="Layout algorithm">
                  {/* A renderer-owned layout is only on offer where its renderer is
                the one drawing, but one already chosen stays listed so the
                selection is never pointing at an option that is not there. */}
                  {LAYOUTS.filter(
                    (l) => l.positions !== "renderer" || renderer === "webgl" || layout === l.id,
                  ).map((l) => (
                    <label key={l.id} className="radio-item" title={l.blurb}>
                      <input
                        type="radio"
                        name="layout"
                        value={l.id}
                        checked={layout === l.id}
                        disabled={!graph}
                        onChange={() => onLayoutChange(l.id)}
                      />
                      <span className="radio-name">{l.name}</span>
                    </label>
                  ))}
                </div>

                {/* Here while a simulation is moving or held, gone once it settles:
              a control for a run, not a setting of the layout. */}
                {layoutActivity !== "idle" && (
                  <div className="btn-row">
                    <button type="button" className="btn" onClick={onLayoutPause}>
                      {layoutActivity === "paused" ? "Resume" : "Pause"}
                    </button>
                  </div>
                )}

                {graph &&
                  layoutDefinition(layout).params.map((param) => {
                    if (param.kind === "number") {
                      const value = Number(layoutParams[param.key] ?? param.default);
                      return (
                        <label key={param.key} className="field">
                          <span className="field-label">
                            {param.name} {param.step < 1 ? value.toFixed(1) : value}
                          </span>
                          <input
                            type="range"
                            className="range"
                            min={param.min}
                            max={param.max}
                            step={param.step}
                            value={value}
                            onChange={(e) => onLayoutParamChange(param.key, Number(e.target.value))}
                          />
                        </label>
                      );
                    }
                    if (param.kind === "merge") {
                      const { weightMerge } = layoutWeights(layoutParams);
                      if (!repeatedRows || !layoutParams[param.column]) return null;
                      return (
                        <WeightMergeSelect
                          key={param.key}
                          value={weightMerge}
                          undirected={graph.undirected}
                          drawn
                          onChange={(merge) => onLayoutParamChange(param.key, merge)}
                        />
                      );
                    }
                    if (param.kind === "boolean") {
                      return (
                        <label key={param.key} className="check-item" title={param.blurb}>
                          <input
                            type="checkbox"
                            checked={Boolean(layoutParams[param.key] ?? param.default)}
                            onChange={(e) => onLayoutParamChange(param.key, e.target.checked)}
                          />
                          <span className="check-name">{param.name}</span>
                        </label>
                      );
                    }
                    // Node params read the node table directly, so only real node
                    // columns can appear; the empty option falls back to the colour.
                    const fromScope =
                      param.scope === "nodes"
                        ? nodeTableColumns
                        : edgeColumns.filter((c) => c.type === "number");
                    const choices = param.numeric
                      ? fromScope.filter((c) => c.type === "number")
                      : fromScope;
                    // One chosen earlier is still read once its column is an end of
                    // the edges, or of another type.
                    const chosen = String(layoutParams[param.key] ?? param.default);
                    const table = param.scope === "nodes" ? doc?.nodes : doc?.edges;
                    const isHeld =
                      !choices.some((c) => c.name === chosen) &&
                      table !== undefined &&
                      hasColumn(table, chosen);
                    return (
                      <label key={param.key} className="field">
                        <span className="field-label">{param.name}</span>
                        <select
                          className="control"
                          value={chosen}
                          onChange={(e) => onLayoutParamChange(param.key, e.target.value)}
                        >
                          <option value="">
                            {param.scope === "nodes" && !param.numeric ? "Same as colour" : "None"}
                          </option>
                          {isHeld && <option>{chosen}</option>}
                          {choices.map((c) => (
                            <option key={c.name}>{c.name}</option>
                          ))}
                        </select>
                      </label>
                    );
                  })}

                <label className="field">
                  <span className="field-label">Spacing {style.spacing.toFixed(1)}</span>
                  <input
                    type="range"
                    className="range"
                    min={0.6}
                    max={1.8}
                    step={0.1}
                    value={style.spacing}
                    disabled={!graph}
                    onChange={(e) => onStyleChange({ spacing: Number(e.target.value) })}
                  />
                </label>
                <label className="check-item">
                  <input
                    type="checkbox"
                    checked={preventOverlap}
                    disabled={!graph}
                    onChange={(e) => onPreventOverlapChange(e.target.checked)}
                  />
                  <span className="check-name">Prevent overlap</span>
                </label>
                <div className="btn-row">
                  <button type="button" className="btn" disabled={!graph} onClick={onSeparate}>
                    Remove overlaps
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={!graph || labelMode === "none"}
                    onClick={onTidyLabels}
                    title="Moves nodes until labels don't overlap"
                  >
                    Separate labels
                  </button>
                </div>
              </div>
            </section>

            <section {...panel("measures")}>
              <div className="step-body">
                {doc && graph ? (
                  <ComputePanel
                    tables={tables}
                    doc={doc}
                    nodeCount={graph.nodes.length}
                    edgeCount={graph.links.length}
                    onCompute={onCompute}
                    onClearComputed={onClearComputed}
                    onShowColumns={onShowColumns}
                  />
                ) : null}
                {doc && graph && (
                  <details className="script-block">
                    <summary>Script</summary>
                    <ScriptPanel onRun={onScript} remember={remember} />
                  </details>
                )}
              </div>
            </section>

            <section {...panel("export")}>
              <div className="step-body">
                <ExportRow label="Image">
                  <button type="button" className="btn" disabled={!graph} onClick={onExportImage}>
                    PNG, SVG…
                  </button>
                </ExportRow>
                <ExportRow label="Graph">
                  <button
                    type="button"
                    className="btn"
                    disabled={!graph}
                    onClick={() => onExportData("gexf")}
                    title="For Gephi. Includes positions and colours."
                  >
                    GEXF
                  </button>
                  <button type="button" className="btn" onClick={() => onExportData("graphml")}>
                    GraphML
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={!graph}
                    onClick={() => onExportData("dot")}
                    title="For Graphviz. Includes colours and sizes."
                  >
                    DOT
                  </button>
                </ExportRow>
                <ExportRow label="Tables">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onExportData("csv")}
                    title="The edges table. The table below exports the rows it shows."
                  >
                    CSV
                  </button>
                </ExportRow>
                <ExportRow label="Project">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onExportData("workspace")}
                    title="Tables, filters, style and layout, to reopen here"
                  >
                    Workspace
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={onExportHtml}
                    title="An interactive copy that opens in any browser"
                  >
                    HTML page
                  </button>
                </ExportRow>
                {doc && [...doc.nodes.columns, ...doc.edges.columns].some((c) => c.computed) && (
                  <CopyMethods doc={doc} />
                )}
                <span className="field-label export-share-label">Share</span>
                <SharePanel
                  ready={doc !== null}
                  buildLink={buildLink}
                  buildFiles={async () => {
                    if (!(await onceRanked())) return null;
                    const input = exportInput();
                    if (!input) return null;
                    const workspace = exportAs("workspace", input);
                    const gexf = exportAs("gexf", input);
                    return gexf.content ? [workspace, gexf] : [workspace];
                  }}
                  description={doc ? `${doc.name} (Network Graph Viewer)` : "Network Graph Viewer"}
                  loadedGistId={gistId}
                  onSaved={onGistSaved}
                  remember={remember}
                  appUrl={appUrl}
                  inAddress={!embedded}
                />
              </div>
            </section>
          </>
        )}

        <footer className="sidebar-footer">
          <a
            href="https://github.com/ScriptSmith/network-graph-viewer"
            target="_blank"
            rel="noreferrer"
          >
            Source on GitHub
          </a>
        </footer>
      </div>
    </aside>
  );
}
