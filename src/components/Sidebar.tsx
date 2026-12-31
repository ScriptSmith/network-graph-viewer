import { useMemo, useRef } from "react";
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
import { FilterChain } from "./FilterChain";
import { PalettePicker } from "./PalettePicker";
import { SampleList } from "./SampleList";
import { EdgeStyleSection, NodeStyleSection } from "./StyleSection";
import { SAMPLES, type SampleNetwork } from "../samples";

interface SidebarProps {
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
  onExport: (format: "svg" | "png") => void;
  /** Which painter is live, for the offers that depend on it. */
  renderer: RendererId;
  /** Whether the live renderer can serialize the scene as SVG at all. */
  svgExport: boolean;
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

/** In the order they appear. Embedded, "data" is dropped and the rest shuffle up. */
const STEPS = ["data", "columns", "filter", "style", "layout", "compute", "export"] as const;

// The update path has its own input so picking a file cannot be mistaken for
// replacing one: same accept list, different meaning on arrival.
export function Sidebar({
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
  onExport,
  renderer,
  svgExport,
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
  const fileInputRef = useRef<HTMLInputElement>(null);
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
      title="New rows under this setup: filters, style, layout, computed columns and your table edits all stay"
    >
      Update data
    </button>
  );

  const activeFilterCount = chain.filter((s) => s.enabled).length;
  const multiTable = (dataset?.tables.length ?? 0) > 1;
  // A workspace, a link and a graph file leave no dataset, only the document.
  const fileName = dataset?.fileName ?? doc?.name;
  // Embedded, the data came from the kernel: there is no file to choose,
  // and a product title inside somebody's notebook is just noise.
  const steps = embedded ? STEPS.filter((k) => k !== "data") : STEPS;
  const stepNo = (key: (typeof STEPS)[number]) =>
    (steps as readonly (typeof STEPS)[number][]).indexOf(key) + 1;

  return (
    <aside className={embedded ? "sidebar sidebar-embedded" : "sidebar"}>
      {!embedded && (
        <header className="brand">
          <h1>
            Network
            <br />
            Graph Viewer
          </h1>
          <p className="tagline">Data in, network out.</p>
        </header>
      )}

      {!embedded && (
        <section className="step">
          <h2 className="step-head">
            <span className="step-no">{stepNo("data")}</span> Data
          </h2>
          <input
            ref={fileInputRef}
            className="visually-hidden"
            type="file"
            accept={ACCEPT}
            onChange={(e) => handleFiles(e.target.files)}
            aria-label="Upload a spreadsheet"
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
          <div className="step-body">
            {sourcePanel}
            {sourcePanel && doc ? (
              <div className="btn-row">
                {canUpdate && updateButton}
                <button type="button" className="btn btn-quiet" onClick={onClear}>
                  Clear
                </button>
              </div>
            ) : doc ? (
              <>
                <div className="file-chip" title={fileName}>
                  <span className="file-name">{fileName}</span>
                  <span className="file-meta">
                    {counted(doc.edges.rows.length, "edge row")} ·{" "}
                    {counted(doc.nodes.rows.length, "node")}
                  </span>
                </div>
                {dataset && multiTable && (
                  <>
                    <label className="field">
                      <span className="field-label">Edge sheet</span>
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
                    <label className="field">
                      <span className="field-label">Node attributes sheet</span>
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
                        <option value="">None (derive from edges)</option>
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
                    title="Start over with this file: the setup goes with the old one"
                  >
                    Replace file
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={onClear}>
                    Clear
                  </button>
                </div>
                {/* The ways in that are not a file, folded away once something
                    is open: they replace what is on screen, so they should be
                    a deliberate reach rather than furniture. */}
                <details className="load-other">
                  <summary>Load something else</summary>
                  <div className="load-other-body">
                    <div className="field">
                      <span className="field-label">Sample networks</span>
                      <SampleList onPick={onSample} all />
                    </div>
                    <div className="field">
                      <span className="field-label">From a GitHub gist</span>
                      <GistLoad onLoad={onGist} />
                    </div>
                    <div className="field">
                      <span className="field-label">From a link</span>
                      <UrlLoad onOpen={onOpenUrl} />
                    </div>
                  </div>
                </details>
              </>
            ) : (
              <>
                <button type="button" className="mini-drop" onClick={pickFile}>
                  <strong>Choose a file</strong>
                  <span>or drop a file or paste cells anywhere on the page</span>
                </button>
                <div className="field">
                  <span className="field-label">Or start from a sample</span>
                  <button type="button" className="btn" onClick={() => onSample(SAMPLES[0])}>
                    Load sample dataset
                  </button>
                  <SampleList onPick={onSample} />
                </div>
                <div className="field">
                  <span className="field-label">Or load a GitHub gist</span>
                  <GistLoad onLoad={onGist} />
                </div>
                <div className="field">
                  <span className="field-label">Or open a file from a link</span>
                  <UrlLoad onOpen={onOpenUrl} />
                </div>
              </>
            )}
          </div>
        </section>
      )}

      <section className={doc ? "step" : "step step-disabled"}>
        <h2 className="step-head">
          <span className="step-no">{stepNo("columns")}</span> Columns
        </h2>
        <div className="step-body">
          {doc ? (
            <>
              <label className="field">
                <span className="field-label">Edge source</span>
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
              <button
                type="button"
                className="btn btn-quiet swap"
                onClick={() =>
                  onMappingChange({ source: doc.mapping.target, target: doc.mapping.source })
                }
                title="Swap source and target"
              >
                ⇅ swap
              </button>
              <label className="field">
                <span className="field-label">Edge target</span>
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
              {doc.mapping.source === doc.mapping.target && (
                <p className="warn">
                  Source and target are the same column, so every edge is a self-loop and gets
                  skipped.
                </p>
              )}
              <label
                className="check-item"
                title="Arrowheads, measures and exported files go by this"
              >
                <input
                  type="checkbox"
                  checked={!doc.undirected}
                  onChange={(e) => onDirectedChange(e.target.checked)}
                />
                <span className="check-name">Edges have a direction</span>
              </label>
              <p className="note">
                {doc.nodes.rows.length} nodes{" "}
                {doc.nodesDeclared ? "from the node sheet" : "derived from the edge endpoints"}.
              </p>
              <label className="check-item">
                <input
                  type="checkbox"
                  checked={showIsolated}
                  onChange={(e) => onShowIsolatedChange(e.target.checked)}
                />
                <span className="check-name">Show nodes with no edges</span>
              </label>
              {graph && graph.skippedRows > 0 && (
                <p className="note">
                  {graph.skippedRows} {graph.skippedRows === 1 ? "row" : "rows"} skipped (empty
                  endpoint or self-loop).
                </p>
              )}
              <BipartiteProjection
                doc={doc}
                labelColumn={styleColumn(style.nodeLabel)}
                onProject={onProject}
              />
            </>
          ) : (
            <p className="note">Load data first.</p>
          )}
        </div>
      </section>

      <section className={doc ? "step" : "step step-disabled"}>
        <h2 className="step-head">
          <span className="step-no">{stepNo("filter")}</span> Filter
          {activeFilterCount > 0 && <span className="step-badge">{activeFilterCount}</span>}
        </h2>
        <div className="step-body">
          {doc ? (
            <FilterChain
              doc={doc}
              chain={chain}
              results={chainResults}
              selectedId={selectedId}
              labels={nodeLabels(doc, styleColumn(style.nodeLabel))}
              showIsolated={showIsolated}
              active={visible}
              remember={remember}
              onChange={onChainChange}
            />
          ) : (
            <p className="note">Load data first.</p>
          )}
        </div>
      </section>

      <section className={doc ? "step" : "step step-disabled"}>
        <h2 className="step-head">
          <span className="step-no">{stepNo("style")}</span> Style
        </h2>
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
                <h3 className="style-group-head">Colors</h3>
                <PalettePicker style={style} onStyleChange={onStyleChange} />
              </div>
            </>
          ) : (
            <p className="note">Load data first.</p>
          )}
        </div>
      </section>

      <section className={graph ? "step" : "step step-disabled"}>
        <h2 className="step-head">
          <span className="step-no">{stepNo("layout")}</span> Layout
        </h2>
        <div className="step-body">
          <div className="radio-list" role="radiogroup" aria-label="Layout algorithm">
            {/* A renderer-owned layout is only on offer where its renderer is
                the one drawing, but one already chosen stays listed so the
                selection is never pointing at an option that is not there. */}
            {LAYOUTS.filter(
              (l) => l.positions !== "renderer" || renderer === "webgl" || layout === l.id,
            ).map((l) => (
              <label key={l.id} className="radio-item">
                <input
                  type="radio"
                  name="layout"
                  value={l.id}
                  checked={layout === l.id}
                  disabled={!graph}
                  onChange={() => onLayoutChange(l.id)}
                />
                <span className="radio-name">{l.name}</span>
                <span className="radio-blurb">{l.blurb}</span>
              </label>
            ))}
          </div>

          {/* Here while a simulation is moving or held, gone once it settles:
              a control for a run, not a setting of the layout. */}
          {layoutActivity !== "idle" && (
            <div className="btn-row">
              <button
                type="button"
                className="btn"
                onClick={onLayoutPause}
                title={
                  layoutActivity === "paused"
                    ? "Set the layout moving again"
                    : "Hold the layout where it stands"
                }
              >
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
                      {param.scope === "nodes" && !param.numeric
                        ? "Whatever colours the nodes"
                        : "None"}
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
            <span className="field-label">Spacing</span>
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
            <span className="check-name">Keep nodes from overlapping</span>
          </label>
          <div className="btn-row">
            <button type="button" className="btn" disabled={!graph} onClick={onSeparate}>
              Fix overlaps now
            </button>
            <button
              type="button"
              className="btn"
              disabled={!graph || labelMode === "none"}
              onClick={onTidyLabels}
              title="Nudge nodes apart until the visible labels stop overlapping"
            >
              Tidy labels
            </button>
          </div>
        </div>
      </section>

      <section className={doc ? "step" : "step step-disabled"}>
        <h2 className="step-head">
          <span className="step-no">{stepNo("compute")}</span> Compute
        </h2>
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
          ) : (
            <p className="note">Load data first.</p>
          )}
          {doc && graph && (
            <details className="script-block">
              <summary>Write your own</summary>
              <ScriptPanel onRun={onScript} remember={remember} />
            </details>
          )}
        </div>
      </section>

      <section className={graph ? "step" : "step step-disabled"}>
        <h2 className="step-head">
          <span className="step-no">{stepNo("export")}</span> Export
        </h2>
        <div className="step-body">
          <div className="btn-row">
            {/* A vector export is a serialization of the SVG scene, so it is
                only on offer while the SVG renderer is the one drawing. */}
            {svgExport && (
              <button
                type="button"
                className="btn"
                disabled={!graph}
                onClick={() => onExport("svg")}
              >
                SVG
              </button>
            )}
            <button type="button" className="btn" disabled={!graph} onClick={() => onExport("png")}>
              PNG
            </button>
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              disabled={!graph}
              onClick={() => onExportData("gexf")}
              title="Gephi's format, including positions and colours"
            >
              GEXF
            </button>
            <button
              type="button"
              className="btn"
              disabled={!doc}
              onClick={() => onExportData("graphml")}
            >
              GraphML
            </button>
            <button
              type="button"
              className="btn"
              disabled={!graph}
              onClick={() => onExportData("dot")}
              title="Graphviz's format, carrying the colours and sizes on screen"
            >
              DOT
            </button>
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              disabled={!doc}
              onClick={() => onExportData("workspace")}
              title="Everything: both tables, filters, styling, layout and positions"
            >
              Workspace
            </button>
            <button
              type="button"
              className="btn"
              disabled={!doc}
              onClick={() => onExportData("csv")}
            >
              CSV
            </button>
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              disabled={!doc}
              onClick={onExportHtml}
              title="One self-contained file: the whole interactive viewer with the data inside"
            >
              HTML page
            </button>
          </div>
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
            description={doc ? `${doc.name} — Network Graph Viewer` : "Network Graph Viewer"}
            loadedGistId={gistId}
            onSaved={onGistSaved}
            remember={remember}
            appUrl={appUrl}
          />
        </div>
      </section>

      <footer className="sidebar-footer">
        {!embedded && <p>Files are parsed in your browser and never uploaded.</p>}
        <a
          href="https://github.com/ScriptSmith/network-graph-viewer"
          target="_blank"
          rel="noreferrer"
        >
          Source on GitHub
        </a>
      </footer>
    </aside>
  );
}
