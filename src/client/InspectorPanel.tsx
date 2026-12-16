import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  BoxSelect,
  Clipboard,
  ChevronsDown,
  ChevronsUp,
  Columns3,
  Component,
  Copy,
  Rows3,
  Download,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { connectorScopeForNode } from "../domain/connectors.js";
import type { GraphOrientation } from "../domain/graph-layout.js";
import { alignOperations } from "../domain/scene.js";
import { canvasFontChoices, CANVAS_FONT_FAMILY, resolveCanvasFont } from "../domain/fonts.js";
import {
  MAGNET_IDS,
  type Arrowhead,
  type Connector,
  type ComponentPropertyDefinition,
  type ComponentPropertyType,
  type DocumentView,
  type CaptureSource,
  type FigureExportReceipt,
  type FigureSource,
  type NodePatch,
  type SceneNode,
  type SceneOperation,
} from "../shared/types.js";
import type { CaptureComparison } from "./editor-session.js";
import type { OperationPlan } from "./document-session.js";
import { ICON_SIZE, PanelHeader, ToolButton } from "./editor-ui.js";

type ApplyOperations = (
  operations: OperationPlan,
  label: string,
) => Promise<unknown>;

export function InspectorPanel({
  document,
  selected,
  selectedConnectors,
  apply,
  onConnectSelected,
  onAutoLayout,
  onCreateComponentFamily,
  onInstantiateComponent,
  onReorderLayer,
  onExportFigure,
  captureComparison,
  onStartCaptureComparison,
  onStopCaptureComparison,
  onCaptureComparisonOpacity,
}: {
  document: DocumentView;
  selected: string[];
  selectedConnectors: string[];
  apply: ApplyOperations;
  onConnectSelected: () => void;
  onAutoLayout: (orientation: GraphOrientation) => void;
  onCreateComponentFamily: () => void;
  onInstantiateComponent: () => void;
  onReorderLayer: (direction: -1 | 1) => void;
  onExportFigure: (
    frameId: string,
    widthMm: number,
  ) => Promise<FigureExportReceipt | null>;
  captureComparison: CaptureComparison | null;
  onStartCaptureComparison: (alternativeId: string) => void;
  onStopCaptureComparison: () => void;
  onCaptureComparisonOpacity: (opacity: number) => void;
}) {
  const first = selected[0] ? document.scene.nodes[selected[0]] : null;
  const connector = selectedConnectors[0]
    ? document.scene.connectors[selectedConnectors[0]]
    : undefined;
  const family = first?.componentFamily
    ? document.scene.componentFamilies[first.componentFamily]
    : undefined;
  const parent = first?.parentId
    ? document.scene.nodes[first.parentId]
    : undefined;
  const freeParent = parent?.layout.mode === "free";
  const figureSource = first?.figureSourceId
    ? document.scene.figureSources[first.figureSourceId]
    : undefined;
  const captureSource = first?.captureSourceId
    ? document.scene.captureSources[first.captureSourceId]
    : undefined;
  const font = first ? resolveCanvasFont(first.style.fontFamily, first.style.fontWeight, first.style.fontSize) : undefined;
  const fontChoices = canvasFontChoices();

  return (
    <aside className="inspector-panel panel">
      <PanelHeader
        title="Inspector"
        detail={
          connector
            ? `${selectedConnectors.length} connector`
            : selected.length
              ? `${selected.length} selected`
              : "No selection"
        }
      />
      {connector ? (
        <ConnectorInspector
          connector={connector}
          document={document}
          apply={apply}
          onAutoLayout={onAutoLayout}
        />
      ) : first ? (
        <>
          <InspectorSection title="Identity">
            <TextField
              label="Name"
              value={first.name}
              onCommit={(name) =>
                void apply(
                  [{ kind: "update", id: first.id, patch: { name } }],
                  "Rename layer",
                )
              }
            />
            <label className="select-field">
              <span>Type</span>
              <output>{first.type}</output>
            </label>
            <label className="select-field">
              <span>Platform</span>
              <select
                value={first.platform}
                onChange={(event) =>
                  commitPatch(
                    first,
                    {
                      platform: event.target.value as SceneNode["platform"],
                    },
                    apply,
                  )
                }
              >
                <option value="shared">Shared</option>
                <option value="web">Web</option>
                <option value="ios">iOS</option>
              </select>
            </label>
          </InspectorSection>

          {figureSource && (
            <FigureSourceInspector source={figureSource} />
          )}
          {captureSource && (
            <CaptureSourceInspector
              source={captureSource}
              node={first}
              comparison={captureComparison}
              onStartComparison={onStartCaptureComparison}
              onStopComparison={onStopCaptureComparison}
              onOpacity={onCaptureComparisonOpacity}
            />
          )}

          <InspectorSection title="Position & size">
            <div className="property-grid">
              <NumberField
                label="X"
                value={first.x}
                onCommit={(x) =>
                  void apply(
                    [{ kind: "update", id: first.id, patch: { x } }],
                    "Set X",
                  )
                }
              />
              <NumberField
                label="Y"
                value={first.y}
                onCommit={(y) =>
                  void apply(
                    [{ kind: "update", id: first.id, patch: { y } }],
                    "Set Y",
                  )
                }
              />
              <NumberField
                label="W"
                value={first.width}
                min={1}
                onCommit={(width) =>
                  void apply(
                    (current) => [
                      {
                        kind: "resize",
                        id: first.id,
                        width,
                        height: current.scene.nodes[first.id]!.height,
                      },
                    ],
                    "Set width",
                  )
                }
              />
              <NumberField
                label="H"
                value={first.height}
                min={1}
                onCommit={(height) =>
                  void apply(
                    (current) => [
                      {
                        kind: "resize",
                        id: first.id,
                        width: current.scene.nodes[first.id]!.width,
                        height,
                      },
                    ],
                    "Set height",
                  )
                }
              />
            </div>
            <AlignmentControls
              document={document}
              selected={selected}
              apply={apply}
            />
          </InspectorSection>

          <InspectorSection title="Layout">
            <label className="select-field">
              <span>Mode</span>
              <select
                value={first.layout.mode}
                onChange={(event) =>
                  commitPatch(
                    first,
                    {
                      layout: {
                        mode: event.target.value as SceneNode["layout"]["mode"],
                      },
                    },
                    apply,
                  )
                }
              >
                <option value="free">Free</option>
                <option value="horizontal">Horizontal stack</option>
                <option value="vertical">Vertical stack</option>
              </select>
            </label>
            <div className="property-grid">
              <NumberField
                label="Gap"
                value={first.layout.gap}
                min={0}
                onCommit={(gap) =>
                  commitPatch(first, { layout: { gap } }, apply)
                }
              />
              <NumberField
                label="Pad"
                value={first.layout.padding}
                min={0}
                onCommit={(padding) =>
                  commitPatch(first, { layout: { padding } }, apply)
                }
              />
            </div>
            <div className="sizing-row">
              <span>Width</span>
              <SizingControl node={first} axis="sizingX" apply={apply} />
            </div>
            <div className="sizing-row">
              <span>Height</span>
              <SizingControl node={first} axis="sizingY" apply={apply} />
            </div>
          </InspectorSection>

          {freeParent && (
            <InspectorSection title="Constraints">
              <label className="select-field">
                <span>Horizontal</span>
                <select
                  value={first.constraints.horizontal}
                  onChange={(event) =>
                    commitPatch(
                      first,
                      {
                        constraints: {
                          horizontal: event.target
                            .value as SceneNode["constraints"]["horizontal"],
                        },
                      },
                      apply,
                    )
                  }
                >
                  <option value="left">Left</option>
                  <option value="center">Center</option>
                  <option value="right">Right</option>
                  <option value="left-right">Left & right</option>
                  <option value="scale">Scale</option>
                </select>
              </label>
              <label className="select-field">
                <span>Vertical</span>
                <select
                  value={first.constraints.vertical}
                  onChange={(event) =>
                    commitPatch(
                      first,
                      {
                        constraints: {
                          vertical: event.target
                            .value as SceneNode["constraints"]["vertical"],
                        },
                      },
                      apply,
                    )
                  }
                >
                  <option value="top">Top</option>
                  <option value="center">Center</option>
                  <option value="bottom">Bottom</option>
                  <option value="top-bottom">Top & bottom</option>
                  <option value="scale">Scale</option>
                </select>
              </label>
            </InspectorSection>
          )}

          <InspectorSection title="Appearance">
            <ColorField
              label="Fill"
              value={first.style.fill}
              onCommit={(fill) =>
                commitPatch(first, { style: { fill } }, apply)
              }
            />
            <ColorField
              label="Text"
              value={first.style.color}
              onCommit={(color) =>
                commitPatch(first, { style: { color } }, apply)
              }
            />
            <div className="property-grid">
              <NumberField
                label="Radius"
                value={first.style.radius}
                min={0}
                onCommit={(radius) =>
                  commitPatch(first, { style: { radius } }, apply)
                }
              />
              <NumberField
                label="Opacity"
                value={Math.round(first.style.opacity * 100)}
                min={0}
                max={100}
                onCommit={(opacity) =>
                  commitPatch(
                    first,
                    { style: { opacity: opacity / 100 } },
                    apply,
                  )
                }
              />
            </div>
          </InspectorSection>

          <InspectorSection title="Typography">
            {first.content.equation !== undefined && <TextField label="Equation" value={first.content.equation} onCommit={(equation) => commitPatch(first, { content: { equation } }, apply)} />}
            {first.content.equation === undefined && <>
              <label className="select-field"><span>Family</span><select aria-label="Font family" value={first.style.fontFamily ?? CANVAS_FONT_FAMILY} onChange={(event) => commitPatch(first, { style: { fontFamily: event.target.value } }, apply)}>
                {!fontChoices.some((font) => font.id === first.style.fontFamily) && first.style.fontFamily && <option value={first.style.fontFamily}>{first.style.fontFamily}</option>}
                {fontChoices.map((font) => <option key={font.id} value={font.id}>{font.label}</option>)}
              </select></label>
              <p className="font-resolution" role="status" data-fallback={Boolean(font!.fallbackReason)}>{font!.fallbackReason ?? `Rendering: ${font!.resolvedFamily} · ${font!.fontWeight}`}</p>
            </>}
            <div className="property-grid">
              <NumberField
                label="Size"
                value={first.style.fontSize}
                min={6}
                onCommit={(fontSize) =>
                  commitPatch(first, { style: { fontSize } }, apply)
                }
              />
              <NumberField
                label="Weight"
                value={first.style.fontWeight}
                min={100}
                max={900}
                onCommit={(fontWeight) =>
                  commitPatch(first, { style: { fontWeight } }, apply)
                }
              />
            </div>
          </InspectorSection>

          {first.style.symbol && <InspectorSection title="Process symbol"><label className="select-field"><span>Shape</span><select value={first.style.symbol} onChange={(event) => commitPatch(first, { style: { symbol: event.target.value as SceneNode["style"]["symbol"] } }, apply)}>{["process", "decision", "terminator", "datastore", "swimlane"].map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}</select></label></InspectorSection>}

          {first.type === "Image" && (
            <InspectorSection title="Image">
              {!first.figureSourceId && !first.captureSourceId && (
                <TextField
                  label="Source"
                  value={first.content.src ?? ""}
                  onCommit={(src) =>
                    commitPatch(first, { content: { src } }, apply)
                  }
                />
              )}
              <TextField
                label="Alt"
                value={first.content.alt ?? ""}
                onCommit={(alt) =>
                  commitPatch(first, { content: { alt } }, apply)
                }
              />
            </InspectorSection>
          )}

          {first.type === "Frame" && (
            <FigureExportControls
              frame={first}
              onExport={onExportFigure}
            />
          )}

          <ComponentControls
            document={document}
            selected={selected}
            node={first}
            family={family}
            apply={apply}
            onCreateComponentFamily={onCreateComponentFamily}
            onInstantiateComponent={onInstantiateComponent}
          />

          <InspectorSection title="Layer">
            <div className="wide-actions">
              <button onClick={() => onReorderLayer(-1)}>
                <ChevronsDown size={14} />
                Backward
              </button>
              <button onClick={() => onReorderLayer(1)}>
                <ChevronsUp size={14} />
                Forward
              </button>
            </div>
          </InspectorSection>
          <InspectorSection title="Diagram">
            <div className="wide-actions">
              <button
                disabled={selected.length !== 2}
                onClick={onConnectSelected}
              >
                Connect selected
              </button>
              <button onClick={() => onAutoLayout("left-to-right")}>
                Layout L→R
              </button>
              <button onClick={() => onAutoLayout("top-to-bottom")}>
                Layout T→B
              </button>
            </div>
          </InspectorSection>
        </>
      ) : (
        <div className="empty-inspector">
          <BoxSelect size={28} />
          <p>Select an object to inspect and edit its properties.</p>
        </div>
      )}
    </aside>
  );
}

function CaptureSourceInspector({
  source,
  node,
  comparison,
  onStartComparison,
  onStopComparison,
  onOpacity,
}: {
  source: CaptureSource;
  node: SceneNode;
  comparison: CaptureComparison | null;
  onStartComparison: (id: string) => void;
  onStopComparison: () => void;
  onOpacity: (opacity: number) => void;
}) {
  const active = comparison?.alternativeId === node.id;
  return (
    <InspectorSection title="Capture evidence">
      <div className="source-inspector-head">
        <span className="source-language language-capture">
          {source.original.mediaType === "application/pdf" ? "PDF" : "IMG"}
        </span>
        <div>
          <strong>{source.name}</strong>
          <small>
            {node.captureRole ?? "unassigned"} · {source.width} × {source.height}
          </small>
        </div>
      </div>
      <dl className="source-metadata">
        <div>
          <dt>Original</dt>
          <dd>{source.original.mediaType}</dd>
        </div>
        <div>
          <dt>Hash</dt>
          <dd title={source.original.sha256}>
            {source.original.sha256.slice(0, 12)}
          </dd>
        </div>
        <div>
          <dt>Bytes</dt>
          <dd>{source.original.byteLength.toLocaleString()}</dd>
        </div>
        {source.pageNumber && (
          <div>
            <dt>Page</dt>
            <dd>
              {source.pageNumber} / {source.pageCount ?? "?"}
            </dd>
          </div>
        )}
        <div>
          <dt>Imported</dt>
          <dd>{new Date(source.importedAt).toLocaleString()}</dd>
        </div>
      </dl>
      {node.captureRole === "uncertainty" && (
        <p className="capture-note">
          Explicit uncertainty — editable, but not asserted as source fact.
        </p>
      )}
      {node.captureRole === "alternative" && (
        <div className="capture-compare-controls">
          <button onClick={active ? onStopComparison : () => onStartComparison(node.id)}>
            {active ? "Stop comparison" : "Compare with source"}
          </button>
          {active && (
            <label>
              <span>Source {Math.round(comparison.opacity * 100)}%</span>
              <input
                aria-label="Source overlay opacity"
                type="range"
                min="0"
                max="100"
                value={Math.round(comparison.opacity * 100)}
                onChange={(event) => onOpacity(Number(event.target.value) / 100)}
              />
            </label>
          )}
        </div>
      )}
    </InspectorSection>
  );
}

function FigureSourceInspector({ source }: { source: FigureSource }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const semantics = [
    ["Question", source.semantics.question],
    ["Authority", source.semantics.authority],
    ["Population", source.semantics.population],
    ["Quantity", `${source.semantics.quantity} · ${source.semantics.units}`],
    ["Groups", source.semantics.groups],
    ["Uncertainty", source.semantics.uncertainty],
    ["Transforms", source.semantics.transformations],
    ["Exclusions", source.semantics.exclusions],
    ["Target", source.semantics.target],
  ];
  return (
    <InspectorSection title="Figure source">
      <div className="source-inspector-head">
        <span className={`source-language language-${source.language}`}>
          {source.language === "matlab" ? "MAT" : "R"}
        </span>
        <div>
          <strong>{source.name}</strong>
          <small>{source.runtime.name} {source.runtime.version}</small>
        </div>
      </div>
      <dl className="source-metadata">
        <div>
          <dt>Source</dt>
          <dd title={source.sourcePath}>{source.sourcePath}</dd>
        </div>
        <div>
          <dt>Source hash</dt>
          <dd>{source.sourceHash.slice(0, 12)}</dd>
        </div>
        <div>
          <dt>Render hash</dt>
          <dd>{source.render.sha256.slice(0, 12)}</dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>{new Date(source.updatedAt).toLocaleString()}</dd>
        </div>
      </dl>
      <div className="semantic-contract">
        {semantics.map(([label, value]) => (
          <div key={label}>
            <span>{label}</span>
            <p>{value}</p>
          </div>
        ))}
      </div>
      {source.rerenderCommand && (
        <button
          className="source-command"
          onClick={() => {
            void navigator.clipboard
              .writeText(source.rerenderCommand!)
              .then(() => setCopyState("copied"))
              .catch(() => setCopyState("failed"));
          }}
        >
          <Clipboard size={13} />
          {copyState === "copied"
            ? "Rerender command copied"
            : copyState === "failed"
              ? "Clipboard unavailable"
              : "Copy rerender command"}
        </button>
      )}
    </InspectorSection>
  );
}

function FigureExportControls({
  frame,
  onExport,
}: {
  frame: SceneNode;
  onExport: (
    frameId: string,
    widthMm: number,
  ) => Promise<FigureExportReceipt | null>;
}) {
  const [width, setWidth] = useState("180");
  const [result, setResult] = useState<FigureExportReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <InspectorSection title="Figure export">
      <div className="export-controls">
        <label>
          <span>Width</span>
          <input
            type="number"
            min={1}
            max={2000}
            step={0.1}
            value={width}
            onChange={(event) => setWidth(event.target.value)}
          />
          <em>mm</em>
        </label>
        <button
          disabled={busy || !Number.isFinite(Number(width)) || Number(width) <= 0}
          onClick={() => {
            setBusy(true);
            void onExport(frame.id, Number(width))
              .then(setResult)
              .finally(() => setBusy(false));
          }}
        >
          <Download size={13} />
          {busy ? "Exporting…" : "SVG + PDF"}
        </button>
      </div>
      {result && (
        <div className="export-receipt" role="status">
          <strong>
            {result.widthMm} × {Math.round(result.heightMm * 10) / 10} mm
          </strong>
          <span title={result.svgPath}>{fileName(result.svgPath)}</span>
          <span title={result.pdfPath}>{fileName(result.pdfPath)}</span>
          <small>{result.sourceIds.length} bound sources · provenance saved</small>
        </div>
      )}
    </InspectorSection>
  );
}

function fileName(value: string): string {
  return value.split("/").at(-1) ?? value;
}

function ConnectorInspector({
  connector,
  document,
  apply,
  onAutoLayout,
}: {
  connector: Connector;
  document: DocumentView;
  apply: ApplyOperations;
  onAutoLayout: (orientation: GraphOrientation) => void;
}) {
  const update = (
    patch: Extract<
      SceneOperation,
      { kind: "updateConnector" }
    >["patch"],
    label: string,
  ) => void apply([{ kind: "updateConnector", id: connector.id, patch }], label);
  const reconnect = (
    endpoint: "start" | "end",
    value: Connector["start"],
    label: string,
  ) =>
    void apply(
      [{ kind: "reconnectConnector", id: connector.id, endpoint, value }],
      label,
    );

  return (
    <>
      <InspectorSection title="Connector">
        <TextField
          label="Name"
          value={connector.name}
          onCommit={(name) => update({ name }, "Rename connector")}
        />
        <TextField
          label="Label"
          value={connector.label.text}
          onCommit={(text) => update({ label: { text } }, "Edit connector label")}
        />
        <div className="property-grid">
          <NumberField
            label="Along"
            value={Math.round(connector.label.position * 100)}
            min={0}
            max={100}
            onCommit={(position) =>
              update(
                { label: { position: position / 100 } },
                "Position connector label",
              )
            }
          />
          <NumberField
            label="Offset"
            value={connector.label.offset}
            onCommit={(offset) =>
              update({ label: { offset } }, "Offset connector label")
            }
          />
        </div>
      </InspectorSection>

      <InspectorSection title="Endpoints">
        <EndpointControl
          title="Start"
          endpoint={connector.start}
          connector={connector}
          document={document}
          onReconnect={(value) =>
            reconnect("start", value, "Reconnect connector start")
          }
        />
        <EndpointControl
          title="End"
          endpoint={connector.end}
          connector={connector}
          document={document}
          onReconnect={(value) =>
            reconnect("end", value, "Reconnect connector end")
          }
        />
      </InspectorSection>

      <InspectorSection title="Line">
        <ColorField
          label="Stroke"
          value={connector.stroke.color}
          onCommit={(color) => update({ stroke: { color } }, "Set line color")}
        />
        <div className="property-grid">
          <NumberField
            label="Width"
            value={connector.stroke.width}
            min={0.5}
            max={20}
            onCommit={(width) =>
              update({ stroke: { width } }, "Set line width")
            }
          />
          <label className="select-field compact-select">
            <span>Dash</span>
            <select
              value={connector.stroke.dash}
              onChange={(event) =>
                update(
                  {
                    stroke: {
                      dash: event.target.value as Connector["stroke"]["dash"],
                    },
                  },
                  "Set line pattern",
                )
              }
            >
              <option value="solid">Solid</option>
              <option value="dashed">Dashed</option>
              <option value="dotted">Dotted</option>
            </select>
          </label>
        </div>
        <ArrowheadControl
          title="Start arrow"
          value={connector.startArrow}
          onChange={(startArrow) =>
            update({ startArrow }, "Set start arrowhead")
          }
        />
        <ArrowheadControl
          title="End arrow"
          value={connector.endArrow}
          onChange={(endArrow) => update({ endArrow }, "Set end arrowhead")}
        />
      </InspectorSection>

      <InspectorSection title="Graph layout">
        <div className="wide-actions">
          <button onClick={() => onAutoLayout("left-to-right")}>
            Left to right
          </button>
          <button onClick={() => onAutoLayout("top-to-bottom")}>
            Top to bottom
          </button>
        </div>
      </InspectorSection>
    </>
  );
}

function EndpointControl({
  title,
  endpoint,
  connector,
  document,
  onReconnect,
}: {
  title: string;
  endpoint: Connector["start"];
  connector: Connector;
  document: DocumentView;
  onReconnect: (endpoint: Connector["start"]) => void;
}) {
  const candidates = Object.values(document.scene.nodes).filter(
    (node) =>
      !node.hidden &&
      !node.locked &&
      connectorScopeForNode(document.scene, node.id) === connector.scopeId,
  );
  return (
    <div className="endpoint-control">
      <strong>{title}</strong>
      {endpoint.kind === "magnet" ? (
        <>
          <label className="select-field">
            <span>Node</span>
            <select
              value={endpoint.nodeId}
              onChange={(event) =>
                onReconnect({
                  kind: "magnet",
                  nodeId: event.target.value,
                  magnet: endpoint.magnet,
                })
              }
            >
              {candidates.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.name}
                </option>
              ))}
            </select>
          </label>
          <label className="select-field">
            <span>Magnet</span>
            <select
              value={endpoint.magnet}
              onChange={(event) =>
                onReconnect({
                  ...endpoint,
                  magnet: event.target.value as (typeof MAGNET_IDS)[number],
                })
              }
            >
              {MAGNET_IDS.map((magnet) => (
                <option key={magnet} value={magnet}>
                  {magnet}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : (
        <div className="property-grid">
          <NumberField
            label="X"
            value={endpoint.x}
            onCommit={(x) => onReconnect({ ...endpoint, x })}
          />
          <NumberField
            label="Y"
            value={endpoint.y}
            onCommit={(y) => onReconnect({ ...endpoint, y })}
          />
        </div>
      )}
    </div>
  );
}

function ArrowheadControl({
  title,
  value,
  onChange,
}: {
  title: string;
  value: Arrowhead;
  onChange: (value: Arrowhead) => void;
}) {
  return (
    <label className="select-field">
      <span>{title}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as Arrowhead)}
      >
        <option value="none">None</option>
        <option value="open-arrow">Open arrow</option>
        <option value="filled-arrow">Filled arrow</option>
        <option value="diamond">Diamond</option>
      </select>
    </label>
  );
}

function SizingControl({
  node,
  axis,
  apply,
}: {
  node: SceneNode;
  axis: "sizingX" | "sizingY";
  apply: ApplyOperations;
}) {
  return (
    <div className="segmented">
      {(["fixed", "hug", "fill"] as const).map((value) => (
        <button
          key={value}
          className={node.layout[axis] === value ? "active" : ""}
          onClick={() =>
            commitPatch(node, { layout: { [axis]: value } }, apply)
          }
        >
          {value}
        </button>
      ))}
    </div>
  );
}

function ComponentControls({
  document,
  selected,
  node,
  family,
  apply,
  onCreateComponentFamily,
  onInstantiateComponent,
}: {
  document: DocumentView;
  selected: string[];
  node: SceneNode;
  family: DocumentView["scene"]["componentFamilies"][string] | undefined;
  apply: ApplyOperations;
  onCreateComponentFamily: () => void;
  onInstantiateComponent: () => void;
}) {
  const owner = findOwningComponent(document, node.id);
  const activeFamily =
    family ??
    (owner?.componentFamily
      ? document.scene.componentFamilies[owner.componentFamily]
      : undefined);
  const propertyTarget = owner && activeFamily ? node : undefined;
  const relevant =
    node.type === "Component" ||
    node.type === "Instance" ||
    Boolean(propertyTarget);
  if (!relevant) return null;

  const expose = (type: ComponentPropertyType) => {
    if (!owner || !activeFamily || !propertyTarget) return;
    try {
      const property = propertyForTarget(
        document,
        activeFamily,
        owner,
        propertyTarget,
        type,
      );
      void apply(
        [
          {
            kind: "upsertComponentProperty",
            familyId: activeFamily.id,
            property,
          },
        ],
        `Expose ${property.name}`,
      );
    } catch {
      // The server owns the final validation; this prevents a knowingly stale UI batch.
      return;
    }
  };

  return (
    <InspectorSection title="Component">
      <div className="component-meta">
        <span>{activeFamily?.name ?? "No family"}</span>
        <em>{node.componentVariant ?? owner?.componentVariant ?? "No variant"}</em>
      </div>
      {node.type === "Instance" && activeFamily && (
        <>
          <label className="select-field">
            <span>Variant</span>
            <select
              value={node.componentSourceId}
              onChange={(event) =>
                void apply(
                  [
                    {
                      kind: "setInstanceVariant",
                      id: node.id,
                      componentId: event.target.value,
                    },
                  ],
                  "Switch component variant",
                )
              }
            >
              {activeFamily.variants.map((id) => {
                const variant = document.scene.nodes[id];
                return (
                  <option key={id} value={id}>
                    {variant?.componentVariant ?? variant?.name ?? id}
                  </option>
                );
              })}
            </select>
          </label>
          <InstancePropertyControls
            document={document}
            instance={node}
            family={activeFamily}
            apply={apply}
          />
        </>
      )}
      {activeFamily && owner && (
        <>
          <div className="property-list">
            {Object.values(activeFamily.properties).map((property) => {
              let canRebind = false;
              try {
                propertyBindingsForTarget(
                  document,
                  activeFamily,
                  owner,
                  propertyTarget ?? owner,
                  property.type,
                );
                canRebind = true;
              } catch {
                canRebind = false;
              }
              return (
                <div className="component-property" key={property.id}>
                  <PropertyTextField
                    label={property.type}
                    value={property.name}
                    onCommit={(name) =>
                      void apply(
                        [
                          {
                            kind: "upsertComponentProperty",
                            familyId: activeFamily.id,
                            property: { ...property, name },
                          },
                        ],
                        "Rename component property",
                      )
                    }
                  />
                  <div className="inline-actions">
                    <button
                      disabled={!canRebind}
                      onClick={() => {
                        if (!propertyTarget) return;
                        const bindings = propertyBindingsForTarget(
                          document,
                          activeFamily,
                          owner,
                          propertyTarget,
                          property.type,
                        );
                        void apply(
                          [
                            {
                              kind: "upsertComponentProperty",
                              familyId: activeFamily.id,
                              property: { ...property, bindings },
                            },
                          ],
                          "Rebind component property",
                        );
                      }}
                    >
                      Rebind
                    </button>
                    <button
                      className="danger-text"
                      onClick={() =>
                        void apply(
                          [
                            {
                              kind: "removeComponentProperty",
                              familyId: activeFamily.id,
                              propertyId: property.id,
                            },
                          ],
                          "Remove component property",
                        )
                      }
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {propertyTarget && (
            <div className="expose-actions">
              <span>Expose {propertyTarget.name}</span>
              <button
                disabled={propertyTarget.content.text === undefined}
                onClick={() => expose("text")}
              >
                Text
              </button>
              <button onClick={() => expose("boolean")}>Visible</button>
              <button
                disabled={
                  propertyTarget.type !== "Instance" ||
                  !propertyTarget.componentFamily
                }
                onClick={() => expose("instance-swap")}
              >
                Swap
              </button>
            </div>
          )}
        </>
      )}
      <div className="wide-actions">
        <button
          disabled={
            !selected.every(
              (id) => document.scene.nodes[id]?.type === "Component",
            )
          }
          onClick={onCreateComponentFamily}
        >
          <Component size={14} />
          Make family
        </button>
        <button
          disabled={node.type !== "Component" || !node.componentFamily}
          onClick={onInstantiateComponent}
        >
          <Copy size={14} />
          Instance
        </button>
      </div>
    </InspectorSection>
  );
}

function InstancePropertyControls({
  document,
  instance,
  family,
  apply,
}: {
  document: DocumentView;
  instance: SceneNode;
  family: DocumentView["scene"]["componentFamilies"][string];
  apply: ApplyOperations;
}) {
  return (
    <div className="instance-properties">
      {Object.values(family.properties).map((property) => {
        const overridden = Object.hasOwn(instance.instanceOverrides, property.id);
        const value = overridden
          ? instance.instanceOverrides[property.id]
          : property.defaultValue;
        return (
          <div className="instance-property" key={property.id}>
            {property.type === "text" && typeof value === "string" && (
              <PropertyTextField
                label={property.name}
                value={value}
                onCommit={(next) =>
                  void apply(
                    [
                      {
                        kind: "setInstanceProperty",
                        id: instance.id,
                        propertyId: property.id,
                        value: next,
                      },
                    ],
                    `Set ${property.name}`,
                  )
                }
              />
            )}
            {property.type === "boolean" && typeof value === "boolean" && (
              <label className="boolean-property">
                <span>{property.name}</span>
                <input
                  type="checkbox"
                  checked={value}
                  onChange={(event) =>
                    void apply(
                      [
                        {
                          kind: "setInstanceProperty",
                          id: instance.id,
                          propertyId: property.id,
                          value: event.target.checked,
                        },
                      ],
                      `Set ${property.name}`,
                    )
                  }
                />
              </label>
            )}
            {property.type === "instance-swap" && typeof value === "string" && (
              <label className="select-field">
                <span>{property.name}</span>
                <select
                  value={value}
                  onChange={(event) =>
                    void apply(
                      [
                        {
                          kind: "setInstanceProperty",
                          id: instance.id,
                          propertyId: property.id,
                          value: event.target.value,
                        },
                      ],
                      `Set ${property.name}`,
                    )
                  }
                >
                  {property.allowedFamilyId &&
                    document.scene.componentFamilies[
                      property.allowedFamilyId
                    ]?.variants.map((variantId) => (
                      <option key={variantId} value={variantId}>
                        {document.scene.nodes[variantId]?.componentVariant ??
                          document.scene.nodes[variantId]?.name ??
                          variantId}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {overridden && (
              <button
                className="clear-override"
                onClick={() =>
                  void apply(
                    [
                      {
                        kind: "clearInstanceProperty",
                        id: instance.id,
                        propertyId: property.id,
                      },
                    ],
                    `Reset ${property.name}`,
                  )
                }
              >
                Use default
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function findOwningComponent(
  document: DocumentView,
  id: string,
): SceneNode | undefined {
  let node = document.scene.nodes[id];
  while (node) {
    if (node.type === "Component") return node;
    node = node.parentId ? document.scene.nodes[node.parentId] : undefined!;
  }
  return undefined;
}

function propertyForTarget(
  document: DocumentView,
  family: DocumentView["scene"]["componentFamilies"][string],
  owner: SceneNode,
  target: SceneNode,
  type: ComponentPropertyType,
): ComponentPropertyDefinition {
  const bindings = propertyBindingsForTarget(
    document,
    family,
    owner,
    target,
    type,
  );
  const id = crypto.randomUUID();
  const property: ComponentPropertyDefinition = {
    id,
    name: target.name,
    type,
    defaultValue:
      type === "text"
        ? target.content.text ?? ""
        : type === "boolean"
          ? !target.hidden
          : target.componentSourceId ?? "",
    bindings,
  };
  if (type === "instance-swap") {
    if (!target.componentFamily) {
      throw new Error("An instance-swap target needs a component family");
    }
    property.allowedFamilyId = target.componentFamily;
  }
  return property;
}

function propertyBindingsForTarget(
  document: DocumentView,
  family: DocumentView["scene"]["componentFamilies"][string],
  owner: SceneNode,
  target: SceneNode,
  type: ComponentPropertyType,
) {
  const path = childPath(document, owner.id, target.id);
  const bindings: ComponentPropertyDefinition["bindings"] = {};
  family.variants.forEach((variantId) => {
    const candidate = nodeAtPath(document, variantId, path);
    const valid =
      type === "text"
        ? candidate.content.text !== undefined
        : type === "instance-swap"
          ? candidate.type === "Instance" &&
            candidate.componentFamily === target.componentFamily
          : true;
    if (!valid) {
      throw new Error(
        `${candidate.name} is not compatible with a ${type} property`,
      );
    }
    bindings[variantId] = { nodeId: candidate.id };
  });
  return bindings;
}

function childPath(
  document: DocumentView,
  rootId: string,
  targetId: string,
) {
  if (rootId === targetId) return [];
  const path: number[] = [];
  let node = document.scene.nodes[targetId];
  while (node?.parentId && node.id !== rootId) {
    const parent = document.scene.nodes[node.parentId];
    if (!parent) break;
    path.unshift(parent.children.indexOf(node.id));
    node = parent;
  }
  if (node?.id !== rootId || path.some((index) => index < 0)) {
    throw new Error(`${targetId} is outside component ${rootId}`);
  }
  return path;
}

function nodeAtPath(
  document: DocumentView,
  rootId: string,
  path: number[],
) {
  let node = document.scene.nodes[rootId];
  path.forEach((index) => {
    const childId = node.children[index];
    const child = childId ? document.scene.nodes[childId] : undefined;
    if (!child) throw new Error(`Variant ${rootId} has no matching target`);
    node = child;
  });
  return node;
}

function AlignmentControls({
  document,
  selected,
  apply,
}: {
  document: DocumentView;
  selected: string[];
  apply: ApplyOperations;
}) {
  const controls = [
    ["Align left", "left", <AlignStartVertical size={ICON_SIZE} />],
    [
      "Align horizontal centers",
      "center",
      <AlignCenterVertical size={ICON_SIZE} />,
    ],
    ["Align right", "right", <AlignEndVertical size={ICON_SIZE} />],
    ["Align top", "top", <AlignStartHorizontal size={ICON_SIZE} />],
    [
      "Align vertical centers",
      "middle",
      <AlignCenterHorizontal size={ICON_SIZE} />,
    ],
    ["Align bottom", "bottom", <AlignEndHorizontal size={ICON_SIZE} />],
    [
      "Distribute horizontally",
      "distribute-x",
      <Columns3 size={ICON_SIZE} />,
    ],
    [
      "Distribute vertically",
      "distribute-y",
      <Rows3 size={ICON_SIZE} />,
    ],
  ] as const;

  return (
    <div className="icon-grid align-grid">
      {controls.map(([label, mode, icon]) => (
        <ToolButton
          key={mode}
          label={label}
          onClick={() =>
            void apply(
              alignOperations(document.scene, selected, mode),
              label,
            )
          }
        >
          {icon}
        </ToolButton>
      ))}
    </div>
  );
}

function InspectorSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="inspector-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(Math.round(value * 100) / 100));
  useEffect(
    () => setDraft(String(Math.round(value * 100) / 100)),
    [value],
  );
  return (
    <label className="number-field">
      <span>{label}</span>
      <input
        type="number"
        value={draft}
        min={min}
        max={max}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const number = Number(draft);
          if (Number.isFinite(number)) onCommit(number);
          else setDraft(String(value));
        }}
        onKeyDown={(event) =>
          event.key === "Enter" && event.currentTarget.blur()
        }
      />
    </label>
  );
}

function TextField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="text-field">
      <span>{label}</span>
      <input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const next = draft.trim();
          if (next && next !== value) onCommit(next);
          else setDraft(value);
        }}
        onKeyDown={(event) =>
          event.key === "Enter" && event.currentTarget.blur()
        }
      />
    </label>
  );
}

function PropertyTextField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="text-field">
      <span>{label}</span>
      <input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== value) onCommit(draft);
        }}
        onKeyDown={(event) =>
          event.key === "Enter" && event.currentTarget.blur()
        }
      />
    </label>
  );
}

function ColorField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="color-field">
      <span>{label}</span>
      <i style={{ background: value }} />
      <input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => onCommit(draft)}
        onKeyDown={(event) =>
          event.key === "Enter" && event.currentTarget.blur()
        }
      />
    </label>
  );
}

function commitPatch(
  node: SceneNode,
  patch: NodePatch,
  apply: ApplyOperations,
) {
  void apply(
    [{ kind: "update", id: node.id, patch }],
    `Update ${node.name}`,
  );
}
