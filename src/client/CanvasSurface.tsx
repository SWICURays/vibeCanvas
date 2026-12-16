import {
  Component,
  Frame,
  Maximize,
  Hand,
  Image as ImageIcon,
  ScanLine,
  Layers3,
  MousePointer2,
  Square,
  SquareDashedMousePointer,
  Type,
  Workflow,
} from "lucide-react";
import {
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  connectorLabelPoint,
  connectorIsVisible,
  endpointWorldPoint,
  magnetPoint,
  routeConnector,
  type ConnectorRoute,
} from "../domain/connectors.js";
import { projectScene } from "../domain/components.js";
import { layoutNodeText } from "../domain/text.js";
import { resolveCanvasFont } from "../domain/fonts.js";
import { processGeometry } from "../domain/process.js";
import { equationSvg } from "../domain/equations.js";
import { captureDataUrl, imageSourceForNode } from "../domain/figures.js";
import {
  applySceneOperations,
  nodeLocalRect,
  nodeRect,
} from "../domain/scene.js";
import {
  MAGNET_IDS,
  type Arrowhead,
  type Connector,
  type Rect,
  type Scene,
  type SceneNode,
  type ScenePoint,
} from "../shared/types.js";
import {
  flatten,
  normalizedRect,
  planTextGrowth,
  resizeOperations,
  translatePreviewScene,
  type Point,
  type ResizeHandle,
} from "./editor-geometry.js";
import type { EditorSession } from "./editor-session.js";
import { ICON_SIZE, ToolButton } from "./editor-ui.js";
import { useCanvasMarks } from "./canvas-marks.js";
import { CanvasMarkControls, CanvasMarkOverlay, useCanvasMarkGesture } from "./CanvasMarks.js";

export function CanvasSurface({ session }: { session: EditorSession }) {
  const captureInputRef = useRef<HTMLInputElement>(null);
  const [droppingCapture, setDroppingCapture] = useState(false);
  const {
    document,
    selected,
    selectedConnectors,
    tool,
    spaceHeld,
    zoom,
    pan,
    drag,
    editingId,
    textPreviewHeight,
    editingConnectorId,
    textDraft,
    connectorLabelDraft,
    guides,
    canvasRef,
    bounds,
    preview,
    resizePreview,
    dropTarget,
    connectorPreview,
    captureComparison,
  } = session;
  const marks = useCanvasMarks(document);
  const markGesture = useCanvasMarkGesture({ document, marks, enabled: tool === "mark", pan, zoom, canvasRef, spaceHeld });
  if (!document) return null;

  const textGrowth =
    editingId && document.scene.nodes[editingId]
      ? planTextGrowth(document, editingId, textPreviewHeight)
      : null;
  let sourceScene = textGrowth?.operations.length
    ? applySceneOperations(document.scene, textGrowth.operations)
    : document.scene;
  if (drag?.kind === "resize" && resizePreview) {
    sourceScene = applySceneOperations(
      sourceScene,
      resizeOperations(drag.bounds, resizePreview, drag.nodes),
    );
  }
  const projection = projectScene(sourceScene);
  const renderScene =
    drag?.kind === "move"
      ? translatePreviewScene(projection.scene, drag.ids, preview)
      : projection.scene;
  const renderDocument = { ...document, scene: renderScene };
  const first = selected[0] ? renderScene.nodes[selected[0]] : null;
  const allNodes = flatten(renderDocument).filter((node) => {
    if (!document.scene.nodes[node.id]) return false;
    let current: SceneNode | undefined = node;
    while (current) {
      if (current.hidden) return false;
      current = current.parentId
        ? renderScene.nodes[current.parentId]
        : undefined;
    }
    return true;
  });
  const selectedSet = new Set(selected);
  const connectorRoutes = Object.values(renderScene.connectors)
    .filter((connector) => connectorIsVisible(renderScene, connector))
    .map((connector) => ({
      connector,
      route: routeConnector(renderScene, connector),
      editable: Boolean(document.scene.connectors[connector.id]),
    }));

  const renderSceneNode = (id: string): ReactNode => {
    const node = renderScene.nodes[id];
    if (node.hidden) return null;
    const visual = node;
    const rect = nodeLocalRect(renderScene, node.id);
    const canonical = document.scene.nodes[id];
    return (
      <div
        key={node.id}
        className={`scene-node type-${node.type.toLowerCase()} ${node.figureSourceId ? "has-figure-source" : ""} ${node.captureSourceId ? "has-capture-source" : ""} ${node.captureRole ? `capture-${node.captureRole}` : ""} ${selectedSet.has(node.id) ? "is-selected" : ""}`}
        style={{
          ...nodeStyle(visual, rect, { x: 0, y: 0 }),
          ...(!canonical ? { pointerEvents: "none" as const } : {}),
        }}
        data-node-id={canonical ? node.id : undefined}
        data-projected-source-id={
          canonical ? undefined : projection.sourceIds[id]
        }
        data-testid={`node-${node.id}`}
        data-review-status={node.review?.status}
        onPointerDown={
          canonical
            ? (event) => session.onNodePointerDown(event, node.id)
            : undefined
        }
        onDoubleClick={
          canonical
            ? (event) => {
                event.stopPropagation();
                session.beginTextEdit(canonical);
              }
            : undefined
        }
      >
        {visual.style.symbol && <ProcessOutline node={visual} rect={rect} />}
        {visual.content.equation ? (
          <EquationNode node={visual} />
        ) : visual.type === "Image" &&
          imageSourceForNode(renderScene, visual) ? (
          <img
            src={imageSourceForNode(renderScene, visual)}
            alt={visual.content.alt ?? ""}
          />
        ) : visual.content.text ? (
          <NodeText node={visual} rect={rect} />
        ) : null}
        {(node.type === "Component" || node.type === "Instance") && (
          <span className="component-glyph">
            <Component size={10} />
          </span>
        )}
        {node.children.map(renderSceneNode)}
        {editingId === node.id && (
          <textarea
            autoFocus
            data-testid="text-editor"
            className="text-editor"
            style={{ height: Math.max(node.height, textPreviewHeight) }}
            value={textDraft}
            onFocus={(event) => {
              const height = measureTextEditor(
                event.currentTarget,
                node.height,
              );
              session.updateTextDraft(textDraft, height);
            }}
            onChange={(event) => {
              const height = measureTextEditor(
                event.currentTarget,
                node.height,
              );
              session.updateTextDraft(event.target.value, height);
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Escape") session.cancelTextEdit();
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.currentTarget.blur();
              }
            }}
            onBlur={(event) =>
              session.finishTextEdit(
                node.id,
                measureTextEditor(event.currentTarget, node.height),
              )
            }
          />
        )}
      </div>
    );
  };

  return (
    <section
      className="canvas-wrap"
      onDragOver={(event) => {
        if (
          !event.dataTransfer.types.includes("Files") ||
          (event.target as Element).closest(
            'textarea,input,[contenteditable="true"]',
          )
        )
          return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDroppingCapture(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node))
          setDroppingCapture(false);
      }}
      onDrop={(event) => {
        setDroppingCapture(false);
        if (
          !event.dataTransfer.files.length ||
          (event.target as Element).closest(
            'textarea,input,[contenteditable="true"]',
          )
        )
          return;
        event.preventDefault();
        session.importCaptureFiles(Array.from(event.dataTransfer.files));
      }}
    >
      {droppingCapture && (
        <div className="capture-drop-target" role="status">
          Drop one image or PDF to prepare a capture
        </div>
      )}
      <div className="floating-tools" aria-label="Canvas tools">
        <ToolButton
          label="Select tool"
          active={tool === "select"}
          onClick={() => session.chooseTool("select")}
        >
          <MousePointer2 size={ICON_SIZE} />
        </ToolButton>
        <ToolButton
          label="Hand tool"
          active={tool === "hand"}
          onClick={() => session.chooseTool("hand")}
        >
          <Hand size={ICON_SIZE} />
        </ToolButton>
        <ToolButton
          label="Connector tool"
          active={tool === "connector"}
          onClick={() => session.chooseTool("connector")}
        >
          <Workflow size={ICON_SIZE} />
        </ToolButton>
        <ToolButton
          label="Point here · draw a review mark (M)"
          active={tool === "mark"}
          disabled={Boolean(document.archivedAt)}
          onClick={() => session.chooseTool(tool === "mark" ? "select" : "mark")}
        >
          <SquareDashedMousePointer size={ICON_SIZE} />
        </ToolButton>
        <span className="tool-divider" />
        <ToolButton
          label="Capture image or PDF"
          onClick={() => captureInputRef.current?.click()}
        >
          <ScanLine size={ICON_SIZE} />
        </ToolButton>
        <input
          ref={captureInputRef}
          className="capture-file-input"
          aria-hidden="true"
          tabIndex={-1}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,.svg,.pdf,image/png,image/jpeg,image/webp,image/svg+xml,application/pdf"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void session.importCapture(file);
          }}
        />
        <span className="tool-divider" />
        <ToolButton
          label="Create frame"
          onClick={() => void session.createNode("Frame")}
        >
          <Frame size={ICON_SIZE} />
        </ToolButton>
        <ToolButton
          label="Create stack"
          onClick={() => void session.createNode("Stack")}
        >
          <Layers3 size={ICON_SIZE} />
        </ToolButton>
        <ToolButton
          label="Create shape"
          onClick={() => void session.createNode("Shape")}
        >
          <Square size={ICON_SIZE} />
        </ToolButton>
        <ToolButton
          label="Create text"
          onClick={() => void session.createNode("Text")}
        >
          <Type size={ICON_SIZE} />
        </ToolButton>
        <ToolButton
          label="Create image"
          onClick={() => void session.createNode("Image")}
        >
          <ImageIcon size={ICON_SIZE} />
        </ToolButton>
        <ToolButton
          label="Create component"
          onClick={() => void session.createNode("Component")}
        >
          <Component size={ICON_SIZE} />
        </ToolButton>
      </div>

      <div
        ref={canvasRef}
        className={`canvas ${tool === "hand" || spaceHeld ? "is-hand" : tool === "mark" ? "is-marking" : ""}`}
        data-testid="canvas"
        onPointerDownCapture={markGesture.onPointerDownCapture}
        onPointerMoveCapture={markGesture.onPointerMoveCapture}
        onPointerUpCapture={markGesture.onPointerUpCapture}
        onPointerCancelCapture={markGesture.onPointerCancelCapture}
        onLostPointerCapture={markGesture.cancel}
        onDoubleClickCapture={(event) => { if (tool === "mark") { event.preventDefault(); event.stopPropagation(); } }}
        onPointerDown={session.onCanvasPointerDown}
        onPointerMove={session.onPointerMove}
        onPointerUp={() => void session.finishPointer()}
        onPointerCancel={session.cancelPointer}
        onWheel={session.onCanvasWheel}
      >
        <div
          className="world"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          <div className="grid-plane" />
          <ConnectorLines
            entries={connectorRoutes}
            selected={new Set(selectedConnectors)}
            onSelect={session.selectConnector}
            onPointerDown={(event, id) => {
              if (tool === "hand" || spaceHeld || event.altKey)
                session.onCanvasPointerDown(event);
              else session.selectConnector(id, event.shiftKey);
            }}
          />
          {renderScene.rootIds.map(renderSceneNode)}
          {captureComparison &&
            (() => {
              const alternative =
                renderScene.nodes[captureComparison.alternativeId];
              const source =
                renderScene.captureSources[captureComparison.sourceId];
              if (!alternative || !source) return null;
              const rect = nodeRect(renderScene, alternative.id);
              return (
                <div
                  className="capture-compare-overlay"
                  data-testid="capture-compare-overlay"
                  style={{
                    ...rectStyle(rect),
                    opacity: captureComparison.opacity,
                  }}
                  aria-hidden="true"
                >
                  <img src={captureDataUrl(source)} alt="" />
                  <span>Source overlay</span>
                </div>
              );
            })()}
          <ConnectorOverlay
            entries={connectorRoutes}
            preview={connectorPreview}
            nodes={allNodes}
            scene={renderScene}
            session={session}
          />
          {allNodes
            .filter((node) => node.type === "Frame")
            .map((node) => {
              const rect = nodeRect(renderScene, node.id);
              return (
                <span
                  key={`label-${node.id}`}
                  className="frame-label"
                  style={{
                    left: rect.x,
                    top: rect.y - 24,
                  }}
                >
                  {node.name}
                </span>
              );
            })}

          {bounds && tool !== "mark" && (
            <div
              className="selection-box"
              data-testid="selection-box"
              style={{
                left: (resizePreview?.x ?? bounds.x) + preview.x,
                top: (resizePreview?.y ?? bounds.y) + preview.y,
                width: resizePreview?.width ?? bounds.width,
                height: resizePreview?.height ?? bounds.height,
              }}
            >
              <span className="selection-count">
                {selected.length > 1
                  ? `${selected.length} selected`
                  : first?.name}
              </span>
              {RESIZE_HANDLES.map((handle) => (
                <button
                  key={handle}
                  aria-label={`Resize selection from ${handle}`}
                  data-testid={`resize-handle-${handle}`}
                  className={`resize-handle resize-${handle}`}
                  onPointerDown={(event) => session.startResize(event, handle)}
                />
              ))}
            </div>
          )}
          {dropTarget?.indicator && (
            <div
              className={`drop-indicator drop-${dropTarget.kind}`}
              data-testid="drop-indicator"
              style={rectStyle(dropTarget.indicator)}
            />
          )}
          {drag?.kind === "marquee" && (
            <div
              className="marquee"
              style={rectStyle(normalizedRect(drag.start, drag.current))}
            />
          )}
          {guides.x !== undefined && (
            <div className="guide guide-v" style={{ left: guides.x }} />
          )}
          {guides.y !== undefined && (
            <div className="guide guide-h" style={{ top: guides.y }} />
          )}
          <CanvasMarkOverlay document={document} marks={marks} preview={markGesture.preview} enabled={tool === "mark"} zoom={zoom} />
        </div>
      </div>

      <CanvasMarkControls document={document} marks={marks} enabled={tool === "mark"} activate={() => session.chooseTool("mark")} selection={bounds} preview={markGesture.preview} />

      <div className="canvas-controls">
        <ToolButton label="Fit whole page (Shift+1)" onClick={session.fitAll}>
          <Maximize size={15} />
        </ToolButton>
        <ToolButton label="Zoom out" onClick={session.zoomOut}>
          −
        </ToolButton>
        <button className="zoom-button" aria-label="Reset zoom to 78%" title="Reset zoom to 78%" onClick={session.resetZoom}>
          {Math.round(zoom * 100)}%
        </button>
        <ToolButton label="Zoom in" onClick={session.zoomIn}>
          +
        </ToolButton>
      </div>
    </section>
  );
}

const RESIZE_HANDLES: ResizeHandle[] = [
  "nw",
  "n",
  "ne",
  "e",
  "se",
  "s",
  "sw",
  "w",
];

function ConnectorLines({
  entries,
  selected,
  onSelect,
  onPointerDown,
}: {
  entries: Array<{
    connector: Connector;
    route: ConnectorRoute;
    editable: boolean;
  }>;
  selected: Set<string>;
  onSelect: (id: string, additive?: boolean) => void;
  onPointerDown: (event: ReactPointerEvent<SVGPathElement>, id: string) => void;
}) {
  return (
    <svg className="connector-lines" aria-label="Scene connectors">
      {entries.map(({ connector, route, editable }) => (
        <g
          key={connector.id}
          className={`connector ${selected.has(connector.id) ? "selected" : ""} route-${route.status}`}
          data-connector-id={connector.id}
        >
          <path
            className="connector-stroke"
            d={pointsToPath(route.points)}
            fill="none"
            stroke={connector.stroke.color}
            strokeWidth={connector.stroke.width}
            strokeDasharray={strokeDash(connector)}
          />
          {renderArrowhead(
            connector.startArrow,
            route.points[0],
            route.points[1],
            connector.stroke.color,
            connector.stroke.width,
          )}
          {renderArrowhead(
            connector.endArrow,
            route.points.at(-1)!,
            route.points.at(-2)!,
            connector.stroke.color,
            connector.stroke.width,
          )}
          {editable && (
            <path
              role="button"
              tabIndex={0}
              aria-label={`Select connector ${connector.name}`}
              className="connector-hit"
              d={pointsToPath(route.points)}
              fill="none"
              onPointerDown={(event) => {
                event.stopPropagation();
                onPointerDown(event, connector.id);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(connector.id, event.shiftKey);
                }
              }}
            />
          )}
        </g>
      ))}
    </svg>
  );
}

function ConnectorOverlay({
  entries,
  preview,
  nodes,
  scene,
  session,
}: {
  entries: Array<{
    connector: Connector;
    route: ConnectorRoute;
    editable: boolean;
  }>;
  preview: ConnectorRoute | null;
  nodes: SceneNode[];
  scene: Scene;
  session: EditorSession;
}) {
  const { document } = session;
  if (!document) return null;
  const selected = new Set(session.selectedConnectors);
  const showAllMagnets =
    session.tool === "connector" ||
    session.drag?.kind === "reconnect" ||
    session.drag?.kind === "connector";
  const magnetNodes = showAllMagnets
    ? nodes.filter((node) => !node.hidden && !node.locked)
    : session.selected
        .map((id) => scene.nodes[id])
        .filter((node): node is SceneNode => Boolean(node));
  return (
    <>
      <svg
        className="connector-overlay"
        aria-label="Connector interaction layer"
      >
        {preview && (
          <path
            className={`connector-preview route-${preview.status}`}
            d={pointsToPath(preview.points)}
            fill="none"
          />
        )}
        {[
          ...new Map(magnetNodes.map((node) => [node.id, node])).values(),
        ].flatMap((node) =>
          MAGNET_IDS.map((magnet) => {
            const point = magnetPoint(scene, node.id, magnet);
            return (
              <circle
                key={`${node.id}:${magnet}`}
                className="magnet-point"
                data-testid={`magnet-${node.id}-${magnet}`}
                cx={point.x}
                cy={point.y}
                r={5}
                aria-label={`${node.name} ${magnet} magnet`}
                onPointerDown={(event) => {
                  if (session.tool === "connector") {
                    session.startConnector(event, node.id, magnet);
                  }
                }}
              />
            );
          }),
        )}
        {entries.map(({ connector, route, editable }) => {
          const label = connectorLabelPoint(
            route,
            connector.label.position,
            connector.label.offset,
          );
          const start = endpointWorldPoint(
            scene,
            connector.scopeId,
            connector.start,
          );
          const end = endpointWorldPoint(
            scene,
            connector.scopeId,
            connector.end,
          );
          return (
            <g key={`overlay-${connector.id}`}>
              {connector.label.text && (
                <text
                  className={`connector-label ${selected.has(connector.id) ? "selected" : ""}`}
                  x={label.x}
                  y={label.y}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  tabIndex={editable ? 0 : undefined}
                  role={editable ? "button" : undefined}
                  aria-label={
                    editable ? `Edit label for ${connector.name}` : undefined
                  }
                  style={editable ? undefined : { pointerEvents: "none" }}
                  onPointerDown={
                    editable
                      ? (event) => {
                          event.stopPropagation();
                          if (
                            session.tool === "hand" ||
                            session.spaceHeld ||
                            event.altKey
                          )
                            session.onCanvasPointerDown(event);
                          else
                            session.selectConnector(
                              connector.id,
                              event.shiftKey,
                            );
                        }
                      : undefined
                  }
                  onDoubleClick={
                    editable
                      ? (event) => {
                          event.stopPropagation();
                          session.beginConnectorLabelEdit(connector.id);
                        }
                      : undefined
                  }
                  onKeyDown={
                    editable
                      ? (event) => {
                          if (event.key === "Enter") {
                            session.beginConnectorLabelEdit(connector.id);
                          }
                        }
                      : undefined
                  }
                >
                  {connector.label.text}
                </text>
              )}
              {route.status === "degraded" && (
                <text
                  className="route-warning"
                  x={route.points[1]?.x ?? route.points[0].x}
                  y={(route.points[1]?.y ?? route.points[0].y) - 8}
                >
                  !
                </text>
              )}
              {selected.has(connector.id) && (
                <>
                  <circle
                    className="endpoint-handle"
                    cx={start.x}
                    cy={start.y}
                    r={6}
                    aria-label={`Reconnect start of ${connector.name}`}
                    onPointerDown={(event) =>
                      session.startReconnect(event, connector.id, "start")
                    }
                  />
                  <circle
                    className="endpoint-handle"
                    cx={end.x}
                    cy={end.y}
                    r={6}
                    aria-label={`Reconnect end of ${connector.name}`}
                    onPointerDown={(event) =>
                      session.startReconnect(event, connector.id, "end")
                    }
                  />
                </>
              )}
            </g>
          );
        })}
      </svg>
      {entries.map(({ connector, route }) => {
        if (session.editingConnectorId !== connector.id) return null;
        const label = connectorLabelPoint(
          route,
          connector.label.position,
          connector.label.offset,
        );
        return (
          <input
            key={`editor-${connector.id}`}
            autoFocus
            className="connector-label-editor"
            data-testid="connector-label-editor"
            style={{ left: label.x, top: label.y }}
            value={session.connectorLabelDraft}
            onChange={(event) =>
              session.updateConnectorLabelDraft(event.target.value)
            }
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Escape") session.cancelConnectorLabelEdit();
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            onBlur={() => session.finishConnectorLabelEdit(connector.id)}
          />
        );
      })}
    </>
  );
}

function pointsToPath(points: ScenePoint[]) {
  return points
    .map((point, index) => `${index ? "L" : "M"} ${point.x} ${point.y}`)
    .join(" ");
}

function NodeText({ node, rect }: { node: SceneNode; rect: Rect }) {
  const text = layoutNodeText(node, rect.width, rect.height);
  return (
    <svg
      className="scene-text"
      width={rect.width}
      height={rect.height}
      style={{
        position: "absolute",
        left: node.style.symbol ? 0 : -node.style.borderWidth,
        top: node.style.symbol ? 0 : -node.style.borderWidth,
        overflow: "visible",
        pointerEvents: "none",
      }}
    >
      <text
        fill={node.style.color}
        fontFamily={text.fontFamily}
        fontSize={text.fontSize}
        fontWeight={text.fontWeight}
        data-canvas-font-requested={text.requestedFamily}
        data-canvas-font-resolved={text.resolvedFamily}
        style={{ fontVariationSettings: text.fontVariationSettings, fontOpticalSizing: "none", fontKerning: "none", fontVariantLigatures: "none" }}
        textAnchor={text.textAnchor}
        xmlSpace="preserve"
      >
        {text.lines.map((line, index) => (
          <tspan key={index} x={line.x} y={line.y}>
            {line.text}
          </tspan>
        ))}
      </text>
    </svg>
  );
}

function ProcessOutline({ node, rect }: { node: SceneNode; rect: Rect }) {
  const geometry = processGeometry(
    node.style.symbol!,
    rect.width,
    rect.height,
    layoutNodeText(node, rect.width, rect.height).headerHeight,
  );
  return (
    <svg
      className="process-outline"
      width={rect.width}
      height={rect.height}
      style={{
        position: "absolute",
        inset: 0,
        overflow: "visible",
        pointerEvents: "none",
      }}
      aria-hidden="true"
    >
      <path
        d={geometry.outline}
        fill={node.style.fill}
        stroke={node.style.borderColor}
        strokeWidth={node.style.borderWidth}
      />
      {geometry.details.map((path, index) => (
        <path
          key={index}
          d={path}
          fill="none"
          stroke={node.style.borderColor}
          strokeWidth={node.style.borderWidth}
        />
      ))}
    </svg>
  );
}

function EquationNode({ node }: { node: SceneNode }) {
  try {
    const rendered = equationSvg(
      node.content.equation!,
      node.style.fontSize,
      node.style.color,
    );
    return (
      <img
        className="equation-content"
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(rendered.svg)}`}
        alt={node.content.equation}
        style={{
          objectFit: "contain",
          width: "100%",
          height: "100%",
          position: "absolute",
          inset: 0,
        }}
      />
    );
  } catch (error) {
    return (
      <span role="status" style={{ color: "#cf5761" }}>
        Equation unavailable:{" "}
        {error instanceof Error ? error.message : "invalid expression"}
      </span>
    );
  }
}

function strokeDash(connector: Connector) {
  if (connector.stroke.dash === "dashed") return "8 6";
  if (connector.stroke.dash === "dotted") return "2 5";
  return undefined;
}

function renderArrowhead(
  kind: Arrowhead,
  tip: ScenePoint,
  adjacent: ScenePoint | undefined,
  color: string,
  width: number,
): ReactNode {
  if (kind === "none" || !adjacent) return null;
  const dx = tip.x - adjacent.x;
  const dy = tip.y - adjacent.y;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const px = -uy;
  const py = ux;
  const size = 8 + width;
  const back = { x: tip.x - ux * size, y: tip.y - uy * size };
  const left = { x: back.x + px * size * 0.55, y: back.y + py * size * 0.55 };
  const right = { x: back.x - px * size * 0.55, y: back.y - py * size * 0.55 };
  if (kind === "open-arrow") {
    return (
      <path
        d={`M ${left.x} ${left.y} L ${tip.x} ${tip.y} L ${right.x} ${right.y}`}
        fill="none"
        stroke={color}
        strokeWidth={width}
        strokeLinejoin="round"
      />
    );
  }
  if (kind === "diamond") {
    const rear = { x: tip.x - ux * size * 2, y: tip.y - uy * size * 2 };
    return (
      <polygon
        points={`${tip.x},${tip.y} ${left.x},${left.y} ${rear.x},${rear.y} ${right.x},${right.y}`}
        fill={color}
        stroke={color}
        strokeWidth={width}
        strokeLinejoin="round"
      />
    );
  }
  return (
    <polygon
      points={`${tip.x},${tip.y} ${left.x},${left.y} ${right.x},${right.y}`}
      fill={color}
      stroke={color}
      strokeWidth={width}
      strokeLinejoin="round"
    />
  );
}

function measureTextEditor(editor: HTMLTextAreaElement, minimumHeight: number) {
  editor.style.height = "0px";
  const height = Math.max(minimumHeight, Math.ceil(editor.scrollHeight + 2));
  editor.style.height = `${height}px`;
  return height;
}

function rectStyle(rect: Rect): CSSProperties {
  return {
    left: rect.x,
    top: rect.y,
    width: rect.width,
    height: rect.height,
  };
}

function nodeStyle(node: SceneNode, rect: Rect, preview: Point): CSSProperties {
  const font = resolveCanvasFont(node.style.fontFamily, node.style.fontWeight, node.style.fontSize);
  return {
    left: rect.x + preview.x,
    top: rect.y + preview.y,
    width: rect.width,
    height: rect.height,
    background: node.style.symbol ? "transparent" : node.style.fill,
    color: node.style.color,
    borderColor: node.style.borderColor,
    borderWidth: node.style.symbol ? 0 : node.style.borderWidth,
    borderRadius: node.style.radius,
    opacity: node.hidden ? 0.28 : node.style.opacity,
    fontSize: node.style.fontSize,
    fontWeight: font.fontWeight,
    fontFamily: font.fontFamily,
    fontVariationSettings: font.fontVariationSettings,
    fontOpticalSizing: "none",
    fontKerning: "none",
    fontVariantLigatures: "none",
    textAlign: node.style.textAlign,
    overflow: node.layout.clip ? "hidden" : "visible",
    pointerEvents: node.locked || node.hidden ? "none" : "auto",
  };
}
