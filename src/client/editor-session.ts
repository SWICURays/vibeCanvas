import {
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  type Dispatch,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  connectorScopeForNode,
  connectorIsVisible,
  endpointWorldPoint,
  pointInScope,
  routeConnector,
} from "../domain/connectors.js";
import {
  connectedComponentNodeIds,
  planGraphLayout,
  type GraphOrientation,
} from "../domain/graph-layout.js";
import {
  duplicateOperations,
  nodeRect,
  selectionBounds,
  snapSelection,
} from "../domain/scene.js";
import {
  makeConnector,
  type ConnectorEndpoint,
  type MagnetId,
  type Rect,
  type SceneNode,
  type SceneOperation,
  type CaptureImport,
  type CaptureSource,
  makeNode,
} from "../shared/types.js";
import { useDocumentSession } from "./document-session.js";
import { createEditorCommands } from "./editor-commands.js";
import {
  createClipboardPayload,
  createPastePlan,
  parseClipboardPayload,
  readSystemClipboard,
  writeSystemClipboard,
} from "./clipboard.js";
import {
  captureImportCopy,
  captureNodeSize,
  prepareCaptureImport,
} from "./capture-import.js";
import {
  flatten,
  isDragGesture,
  normalizedRect,
  reorderedSiblingOrder,
  resizeBounds,
  resizeOperations,
  resolveCanvasDrop,
  resolveLayerDrop,
  resolveMagnetTarget,
  planTextGrowth,
  topLevelIds,
  type DropTarget,
  type Point,
  type ResizeHandle,
} from "./editor-geometry.js";
import { api } from "./api.js";

import { subscribeWorkspaceEvents } from "./workspace-events.js";

export type Tool = "select" | "hand" | "connector" | "mark";
export interface CaptureComparison {
  sourceId: string;
  alternativeId: string;
  opacity: number;
}
export type DragState =
  | { kind: "pan"; start: Point; origin: Point }
  | { kind: "marquee"; start: Point; current: Point; additive: boolean }
  | { kind: "move"; start: Point; ids: string[]; current: Point }
  | {
      kind: "resize";
      start: Point;
      current: Point;
      bounds: Rect;
      nodes: Array<{ id: string; local: Rect; world: Rect }>;
      handle: ResizeHandle;
      preserveAspect: boolean;
      fromCenter: boolean;
    }
  | {
      kind: "connector";
      start: ConnectorEndpoint;
      scopeId: string | null;
      current: Point;
    }
  | {
      kind: "reconnect";
      connectorId: string;
      endpoint: "start" | "end";
      scopeId: string | null;
      current: Point;
    };

const snap = (value: number) => Math.round(value / 8) * 8;
const intersect = (a: Rect, b: Rect) =>
  a.x <= b.x + b.width &&
  a.x + a.width >= b.x &&
  a.y <= b.y + b.height &&
  a.y + a.height >= b.y;

export function useEditorSession() {
  const {
    document,
    status,
    loadDocument,
    error,
    loading,
    isSaving,
    connection,
    retry,
    runDocumentCommand,
    apply,
    history,
    exportFigure,
    importCapture: persistCapture,
    showStatus,
  } = useDocumentSession();
  const [selected, updateSelected] = useState<string[]>([]);
  const [selectionIntent, setSelectionIntent] = useState(0);
  const selectionIntentRef = useRef(0);
  const [selectedConnectors, updateSelectedConnectors] = useState<string[]>([]);
  const currentDocumentId = useRef(document?.id);
  currentDocumentId.current = document?.id;
  const setSelected: Dispatch<SetStateAction<string[]>> = (next) => {
    if (currentDocumentId.current === document?.id) {
      updateSelected(next);
      setSelectionIntent(++selectionIntentRef.current);
    }
  };
  const setSelectedConnectors: Dispatch<SetStateAction<string[]>> = (next) => {
    if (currentDocumentId.current === document?.id)
      updateSelectedConnectors(next);
  };
  const [tool, setTool] = useState<Tool>("select");
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [zoom, setZoom] = useState(0.78);
  const [pan, setPan] = useState<Point>({ x: 56, y: 54 });
  const pageViewports = useRef(new Map<string, { zoom: number; pan: Point }>());
  const viewportOwner = useRef<string | undefined>(undefined);
  const currentViewport = useRef({ zoom, pan });
  currentViewport.current = { zoom, pan };
  const [drag, setDrag] = useState<DragState | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState("");
  const [textPreviewHeight, setTextPreviewHeight] = useState(0);
  const [editingConnectorId, setEditingConnectorId] = useState<string | null>(
    null,
  );
  const [connectorLabelDraft, setConnectorLabelDraft] = useState("");
  const [captureComparison, setCaptureComparison] =
    useState<CaptureComparison | null>(null);
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const canvasRef = useRef<HTMLDivElement>(null);
  const pasteCount = useRef(0);
  const [captureDraft, setCaptureDraft] = useState<{
    documentId: string;
    source: CaptureImport | CaptureSource;
    file?: File;
  } | null>(null);
  const captureGeneration = useRef(0);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [followAgentFocus, setFollowAgentFocus] = useState(true);
  const [focusError, setFocusError] = useState<string | null>(null);
  type Focus = NonNullable<Awaited<ReturnType<typeof api.getFocus>>>;
  const pendingFocus = useRef<Focus | null>(null);
  const observedFocus = useRef<{ runtimeId: string; sequence: number } | null>(null);
  const focusReadGeneration = useRef(0);
  const focusWriteQueue = useRef<Promise<void>>(Promise.resolve());
  const focusReceiver = useRef<(focus: Focus) => void>(() => {});
  const observeFocus = (focus: Focus) => {
    const previous = observedFocus.current;
    if (previous?.runtimeId === focus.runtimeId && focus.sequence <= previous.sequence) return false;
    observedFocus.current = { runtimeId: focus.runtimeId, sequence: focus.sequence };
    return true;
  };
  focusReceiver.current = (focus) => {
    if (!observeFocus(focus)) return;
    if (!followAgentFocus || focus.actor !== "mcp") return;
    pendingFocus.current = focus;
    window.dispatchEvent(
      new CustomEvent("vibe-canvas-open", { detail: focus.documentId }),
    );
    if (focus.documentId === document?.id) {
      updateSelected(focus.nodeIds.filter((id) => document.scene.nodes[id]));
      updateSelectedConnectors([]);
      fitBounds(
        selectionBounds(
          document.scene,
          focus.nodeIds.filter((id) => document.scene.nodes[id]),
        ),
      );
      pendingFocus.current = null;
    }
  };
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let active = true;
    const offFocus = subscribeWorkspaceEvents("focus", (data) => {
      try {
        const focus = JSON.parse(data) as Focus;
        // A live observation supersedes reads started against an older runtime.
        focusReadGeneration.current++;
        focusReceiver.current(
          focus,
        );
        setFocusError(null);
      } catch {
        setFocusError("Agent focus could not be read");
      }
    });
    const offReady = subscribeWorkspaceEvents("ready", () => {
      const generation = ++focusReadGeneration.current;
      setFocusError(null);
      const id = currentDocumentId.current;
      const intent = selectionIntentRef.current;
      // A hidden window may have missed an agent request for another document.
      // Catch up globally, but never supersede a newer human navigation/selection.
      void api
        .getFocus()
        .then((focus) => {
          if (
            active &&
            generation === focusReadGeneration.current &&
            id === currentDocumentId.current &&
            intent === selectionIntentRef.current &&
            focus
          )
            focusReceiver.current(focus);
        })
        .catch(() => {
          if (active && generation === focusReadGeneration.current && id === currentDocumentId.current && intent === selectionIntentRef.current)
            setFocusError("Agent focus could not catch up");
        });
    });
    const offError = subscribeWorkspaceEvents("error", () => {
      focusReadGeneration.current++;
      setFocusError("Agent focus is reconnecting");
    });
    return () => {
      active = false;
      offFocus(); offReady(); offError();
    };
  }, []);
  useEffect(() => {
    if (!document || !followAgentFocus) return;
    let active = true;
    const intent = selectionIntentRef.current;
    const generation = focusReadGeneration.current;
    void api
      .getFocus(document.id)
      .then((focus) => {
        if (active && generation === focusReadGeneration.current && intent === selectionIntentRef.current && focus)
          focusReceiver.current(focus);
      })
      .catch(() => {
        if (active && generation === focusReadGeneration.current && intent === selectionIntentRef.current)
          setFocusError(
            "Agent focus is unavailable; canvas editing still works",
          );
      });
    return () => {
      active = false;
    };
  }, [document?.id, followAgentFocus]);
  const publishedIntent = useRef(0);
  useEffect(() => {
    if (!document || selectionIntent === publishedIntent.current) return;
    publishedIntent.current = selectionIntent;
    const documentId = document.id,
      nodeIds = [...selected];
    focusWriteQueue.current = focusWriteQueue.current.then(async () => {
      const generation = focusReadGeneration.current;
      try {
        const focus = await api.setFocus(documentId, nodeIds);
        if (generation === focusReadGeneration.current) observeFocus(focus);
        setFocusError(null);
      } catch {
        setFocusError("Selection could not be shared with the agent");
      }
    });
  }, [selectionIntent, selected, document?.id]);

  useEffect(() => {
    if (document?.id && viewportOwner.current !== document.id) {
      if (viewportOwner.current) pageViewports.current.set(viewportOwner.current, currentViewport.current);
      viewportOwner.current = document.id;
      let remembered = pageViewports.current.get(document.id);
      if (!remembered) {
        try {
          const stored = JSON.parse(window.localStorage.getItem(`vibe-canvas:viewport:${document.id}`) ?? "null");
          if (stored && Number.isFinite(stored.zoom) && stored.zoom >= .01 && stored.zoom <= 2.5
            && Number.isFinite(stored.pan?.x) && Number.isFinite(stored.pan?.y)) remembered = stored;
        } catch { /* Viewport preferences are disposable, never document truth. */ }
      }
      setZoom(remembered?.zoom ?? .78); setPan(remembered?.pan ?? { x: 56, y: 54 });
    }
    updateSelected([]);
    updateSelectedConnectors([]);
    setDrag(null);
    setGuides({});
    setEditingId(null);
    setEditingConnectorId(null);
    setCaptureComparison(null);
    setCaptureDraft(null);
    captureGeneration.current++;
    const pending = pendingFocus.current;
    if (document && pending?.documentId === document.id && followAgentFocus) {
      const ids = pending.nodeIds.filter((id) => document.scene.nodes[id]);
      updateSelected(ids);
      fitBounds(selectionBounds(document.scene, ids));
      pendingFocus.current = null;
    }
  }, [document?.id]);

  useEffect(() => {
    if (!document) return;
    const id = document.id;
    const timer = window.setTimeout(() => {
      pageViewports.current.set(id, { zoom, pan });
      try { window.localStorage.setItem(`vibe-canvas:viewport:${id}`, JSON.stringify({ zoom, pan })); } catch { /* Storage may be unavailable. */ }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [document?.id, zoom, pan]);

  useEffect(() => {
    if (!document) return;
    updateSelected((current) =>
      current.filter((nodeId) => document.scene.nodes[nodeId]),
    );
    setSelectedConnectors((current) =>
      current.filter((id) => document.scene.connectors[id]),
    );
    setCaptureComparison((current) =>
      current &&
      document.scene.captureSources[current.sourceId] &&
      document.scene.nodes[current.alternativeId]?.captureRole === "alternative"
        ? current
        : null,
    );
  }, [document]);

  const worldPoint = (event: { clientX: number; clientY: number }): Point => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - pan.x) / zoom,
      y: (event.clientY - rect.top - pan.y) / zoom,
    };
  };

  const onCanvasPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || !document) return;
    canvasRef.current?.setPointerCapture(event.pointerId);
    if (tool === "hand" || spaceHeld || event.nativeEvent.altKey) {
      setDrag({
        kind: "pan",
        start: { x: event.clientX, y: event.clientY },
        origin: pan,
      });
      return;
    }
    const point = worldPoint(event);
    setSelectedConnectors([]);
    if (tool === "connector") {
      setSelected([]);
      return;
    }
    if (!event.shiftKey) setSelected([]);
    setDrag({
      kind: "marquee",
      start: point,
      current: point,
      additive: event.shiftKey,
    });
  };

  const onNodePointerDown = (event: ReactPointerEvent, id: string) => {
    if (tool === "hand" || spaceHeld || event.altKey) {
      onCanvasPointerDown(event);
      event.stopPropagation();
      return;
    }
    event.stopPropagation();
    if (event.button !== 0 || !document) return;
    if (tool === "connector") return;
    canvasRef.current?.setPointerCapture(event.pointerId);
    setSelectedConnectors([]);
    let ids = selected;
    if (event.shiftKey) {
      ids = selected.includes(id)
        ? selected.filter((item) => item !== id)
        : [...selected, id];
      setSelected(ids);
    } else if (!selected.includes(id)) {
      ids = [id];
      setSelected(ids);
    }
    setDrag({
      kind: "move",
      start: worldPoint(event),
      current: worldPoint(event),
      ids: topLevelIds(document, ids),
    });
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    if (!drag || !document) return;
    if (drag.kind === "pan") {
      setPan({
        x: drag.origin.x + event.clientX - drag.start.x,
        y: drag.origin.y + event.clientY - drag.start.y,
      });
      return;
    }
    const current = worldPoint(event);
    setDrag({ ...drag, current });
    if (drag.kind === "move" && isDragGesture(drag.start, drag.current, zoom)) {
      const snapped = snapSelection(
        document.scene,
        drag.ids,
        snap(current.x - drag.start.x),
        snap(current.y - drag.start.y),
        6 / zoom,
      );
      setGuides(snapped.guides);
    }
    if (drag.kind === "resize") {
      setDrag({
        ...drag,
        current,
        preserveAspect: event.shiftKey,
        fromCenter: event.altKey,
      });
    }
  };

  const finishPointer = async () => {
    if (!drag || !document) return;
    // End this gesture synchronously so a slow write cannot consume a new one.
    setGuides({});
    setDrag(null);
    if (drag.kind === "connector") {
      const startPoint = endpointWorldPoint(
        document.scene,
        drag.scopeId,
        drag.start,
      );
      if (isDragGesture(startPoint, drag.current, zoom)) {
        const end = resolveMagnetTarget(
          document,
          drag.current,
          drag.scopeId,
          14 / zoom,
        ) ?? {
          kind: "point" as const,
          ...pointInScope(document.scene, drag.scopeId, drag.current),
        };
        const id = crypto.randomUUID();
        const committed = await apply(
          [
            {
              kind: "createConnector",
              connector: makeConnector({
                id,
                name: "Connector",
                scopeId: drag.scopeId,
                start: drag.start,
                end,
              }),
            },
          ],
          "Create connector",
        );
        if (committed) {
          setSelected([]);
          setSelectedConnectors([id]);
        }
      }
    }
    if (drag.kind === "reconnect") {
      const connector = document.scene.connectors[drag.connectorId];
      if (connector) {
        const value = resolveMagnetTarget(
          document,
          drag.current,
          drag.scopeId,
          14 / zoom,
        ) ?? {
          kind: "point" as const,
          ...pointInScope(document.scene, drag.scopeId, drag.current),
        };
        if (
          JSON.stringify(connector[drag.endpoint]) !== JSON.stringify(value)
        ) {
          await apply(
            [
              {
                kind: "reconnectConnector",
                id: connector.id,
                endpoint: drag.endpoint,
                value,
              },
            ],
            "Reconnect connector",
          );
        }
      }
    }
    if (drag.kind === "marquee") {
      const rect = normalizedRect(drag.start, drag.current);
      const hits = flatten(document)
        .filter((node) => !node.locked && !node.hidden)
        .filter((node) => intersect(rect, nodeRect(document.scene, node.id)))
        .map((node) => node.id);
      setSelected(drag.additive ? [...new Set([...selected, ...hits])] : hits);
    }
    if (drag.kind === "move" && isDragGesture(drag.start, drag.current, zoom)) {
      const snapped = snapSelection(
        document.scene,
        drag.ids,
        snap(drag.current.x - drag.start.x),
        snap(drag.current.y - drag.start.y),
        6 / zoom,
      );
      const { dx, dy } = snapped;
      const parents = new Set(
        drag.ids.map((id) => document.scene.nodes[id].parentId),
      );
      const currentParentId =
        parents.size === 1 ? document.scene.nodes[drag.ids[0]]?.parentId : null;
      const target = resolveCanvasDrop(document, drag.ids, drag.current);
      const targetParent = target.parentId
        ? document.scene.nodes[target.parentId]
        : null;
      if (
        parents.size === 1 &&
        currentParentId === target.parentId &&
        targetParent &&
        targetParent.layout.mode !== "free"
      ) {
        const nextOrder = reorderedSiblingOrder(
          targetParent.children,
          drag.ids,
          target.index,
        );
        if (
          nextOrder.some(
            (id, itemIndex) => targetParent.children[itemIndex] !== id,
          )
        ) {
          await apply(
            [
              {
                kind: "reorder",
                parentId: target.parentId,
                ids: drag.ids,
                index: target.index,
              },
            ],
            "Reorder stack block",
          );
        }
      } else if (parents.size !== 1 || currentParentId !== target.parentId) {
        const operations: SceneOperation[] = [
          {
            kind: "reparent",
            ids: drag.ids,
            parentId: target.parentId,
            index: target.index,
            preservePosition: true,
          },
        ];
        if (
          (!targetParent || targetParent.layout.mode === "free") &&
          (dx || dy)
        ) {
          operations.push({ kind: "move", ids: drag.ids, dx, dy });
        }
        await apply(operations, "Reparent selection");
      } else if (dx || dy) {
        await apply(
          [{ kind: "move", ids: drag.ids, dx, dy }],
          "Move selection",
        );
      }
    }
    if (drag.kind === "resize") {
      const next = resizeBounds(
        drag.bounds,
        drag.start,
        drag.current,
        drag.handle,
        drag.preserveAspect,
        drag.fromCenter,
      );
      if (
        next.x !== drag.bounds.x ||
        next.y !== drag.bounds.y ||
        next.width !== drag.bounds.width ||
        next.height !== drag.bounds.height
      ) {
        await apply(
          resizeOperations(drag.bounds, next, drag.nodes),
          "Resize selection",
        );
      }
    }
  };

  const startResize = (event: ReactPointerEvent, handle: ResizeHandle) => {
    event.stopPropagation();
    if (!document) return;
    const ids = topLevelIds(document, selected);
    const bounds = selectionBounds(document.scene, ids);
    if (!bounds) return;
    if (ids.some((id) => document.scene.nodes[id].locked)) {
      showStatus("Locked selections cannot be resized");
      return;
    }
    canvasRef.current?.setPointerCapture(event.pointerId);
    const point = worldPoint(event);
    setDrag({
      kind: "resize",
      start: point,
      current: point,
      bounds,
      handle,
      preserveAspect: event.shiftKey,
      fromCenter: event.altKey,
      nodes: ids.map((id) => ({
        id,
        local: {
          x: document.scene.nodes[id].x,
          y: document.scene.nodes[id].y,
          width: document.scene.nodes[id].width,
          height: document.scene.nodes[id].height,
        },
        world: nodeRect(document.scene, id),
      })),
    });
  };

  const startConnector = (
    event: ReactPointerEvent,
    nodeId: string,
    magnet: MagnetId,
  ) => {
    event.stopPropagation();
    if (!document || event.button !== 0) return;
    const node = document.scene.nodes[nodeId];
    if (!node || node.locked || node.hidden) return;
    canvasRef.current?.setPointerCapture(event.pointerId);
    const scopeId = connectorScopeForNode(document.scene, nodeId);
    const start: ConnectorEndpoint = { kind: "magnet", nodeId, magnet };
    const point = endpointWorldPoint(document.scene, scopeId, start);
    setSelectedConnectors([]);
    setDrag({
      kind: "connector",
      start,
      scopeId,
      current: { x: point.x, y: point.y },
    });
  };

  const startReconnect = (
    event: ReactPointerEvent,
    connectorId: string,
    endpoint: "start" | "end",
  ) => {
    event.stopPropagation();
    if (!document || event.button !== 0) return;
    const connector = document.scene.connectors[connectorId];
    if (!connector) return;
    canvasRef.current?.setPointerCapture(event.pointerId);
    const point = endpointWorldPoint(
      document.scene,
      connector.scopeId,
      connector[endpoint],
    );
    setDrag({
      kind: "reconnect",
      connectorId,
      endpoint,
      scopeId: connector.scopeId,
      current: { x: point.x, y: point.y },
    });
  };

  const selectConnector = (id: string, additive = false) => {
    if (!document?.scene.connectors[id]) return;
    setSelected([]);
    setSelectedConnectors((current) =>
      additive ? [...new Set([...current, id])] : [id],
    );
  };

  const beginConnectorLabelEdit = (id: string) => {
    const connector = document?.scene.connectors[id];
    if (!connector) return;
    selectConnector(id);
    setEditingConnectorId(id);
    setConnectorLabelDraft(connector.label.text);
  };

  const finishConnectorLabelEdit = (id: string) => {
    const connector = document?.scene.connectors[id];
    if (connector && connector.label.text !== connectorLabelDraft) {
      void apply(
        [
          {
            kind: "updateConnector",
            id,
            patch: { label: { text: connectorLabelDraft } },
          },
        ],
        "Edit connector label",
      );
    }
    setEditingConnectorId(null);
  };

  const copySelection = async () => {
    if (!document || (!selected.length && !selectedConnectors.length)) {
      showStatus("Select something to copy");
      return;
    }
    try {
      const connectorNodes = selectedConnectors.flatMap((id) =>
        connectedComponentNodeIds(document.scene, id),
      );
      const payload = createClipboardPayload(
        document,
        [...new Set([...selected, ...connectorNodes])],
        selectedConnectors,
      );
      const destination = await writeSystemClipboard(payload);
      showStatus(
        destination === "system"
          ? "Copied structured Vibe Canvas content"
          : "Copied to this Vibe Canvas session; system clipboard unavailable",
      );
    } catch (error) {
      showStatus(error instanceof Error ? error.message : "Copy failed");
    }
  };

  const cutSelection = async () => {
    if (!document || (!selected.length && !selectedConnectors.length)) {
      showStatus("Select something to cut");
      return;
    }
    try {
      const connectorNodes = selectedConnectors.flatMap((id) =>
        connectedComponentNodeIds(document.scene, id),
      );
      const payload = createClipboardPayload(
        document,
        [...new Set([...selected, ...connectorNodes])],
        selectedConnectors,
      );
      const destination = await writeSystemClipboard(payload);
      if (destination !== "system") {
        showStatus(
          "Cut cancelled; content is copied in this session but the system clipboard is unavailable",
        );
        return;
      }
      const ids = topLevelIds(document, selected);
      const committed = await apply(
        ids.length
          ? [{ kind: "delete", ids }]
          : [{ kind: "deleteConnector", ids: selectedConnectors }],
        "Cut selection",
      );
      if (committed) {
        setSelected([]);
        setSelectedConnectors([]);
      }
    } catch (error) {
      showStatus(error instanceof Error ? error.message : "Cut failed");
    }
  };

  const pasteClipboard = async (text?: string) => {
    if (!document) return;
    try {
      if (text === undefined && navigator.clipboard?.read) {
        try {
          const items = await navigator.clipboard.read();
          const item = items.find((item) =>
            item.types.some((type) => type.startsWith("image/")),
          );
          if (item) {
            const type = item.types.find((type) => type.startsWith("image/"))!;
            const blob = await item.getType(type);
            await importCapture(
              new File([blob], `Pasted image.${type.split("/")[1]}`, { type }),
            );
            return;
          }
        } catch {
          /* Browser clipboard permission may only allow the native paste event. */
        }
      }
      const payload = parseClipboardPayload(
        text ?? (await readSystemClipboard()),
      );
      pasteCount.current += 1;
      const offset = 24 * (((pasteCount.current - 1) % 6) + 1);
      let plan: ReturnType<typeof createPastePlan> | undefined;
      const committed = await apply((current) => {
        plan = createPastePlan(current, payload, selected.filter((id) => current.scene.nodes[id]), offset);
        return plan.operations;
      }, "Paste selection");
      if (committed && plan) {
        setSelected(plan.selectedIds);
        setSelectedConnectors(
          plan.selectedIds.length ? [] : plan.selectedConnectorIds,
        );
      }
    } catch (error) {
      showStatus(error instanceof Error ? error.message : "Paste failed");
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !document ||
        editingId ||
        editingConnectorId ||
        event.isComposing ||
        event.defaultPrevented ||
        isControlTarget(event.target)
      ) {
        return;
      }
      if (event.code === "Space") {
        event.preventDefault();
        setSpaceHeld(true);
        return;
      }
      if (event.key === "Escape") {
        setSelected([]);
        setSelectedConnectors([]);
        setTool("select");
        setDrag(null);
        setGuides({});
        return;
      }
      const command = event.metaKey || event.ctrlKey;
      if (!command && !event.altKey && event.key.toLowerCase() === "m") {
        event.preventDefault();
        setTool("mark");
        setDrag(null);
        return;
      }
      if (command && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setSelected(document.scene.rootIds);
        setSelectedConnectors([]);
        return;
      }
      if (command && event.key.toLowerCase() === "z") {
        event.preventDefault();
        void history(event.shiftKey ? "redo" : "undo");
        return;
      }
      if (command && event.key.toLowerCase() === "c") {
        event.preventDefault();
        void copySelection();
        return;
      }
      if (command && event.key.toLowerCase() === "x") {
        event.preventDefault();
        void cutSelection();
        return;
      }
      if (command && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandPaletteOpen(true);
        return;
      }
      if (command && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setNavigationOpen(true);
        return;
      }
      if (event.shiftKey && event.code === "Digit1") {
        event.preventDefault();
        fitAll();
        return;
      }
      if (event.shiftKey && event.code === "Digit2") {
        event.preventDefault();
        fitSelection();
        return;
      }
      if (command && event.key.toLowerCase() === "d") {
        event.preventDefault();
        void apply(
          duplicateOperations(document.scene, topLevelIds(document, selected)),
          "Duplicate selection",
        );
        return;
      }
      if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        void deleteCurrentSelection();
        return;
      }
      const delta = event.shiftKey ? 10 : 1;
      const movement: Record<string, Point> = {
        ArrowLeft: { x: -delta, y: 0 },
        ArrowRight: { x: delta, y: 0 },
        ArrowUp: { x: 0, y: -delta },
        ArrowDown: { x: 0, y: delta },
      };
      if (movement[event.key] && selected.length) {
        event.preventDefault();
        const point = movement[event.key];
        void apply(
          [
            {
              kind: "move",
              ids: topLevelIds(document, selected),
              dx: point.x,
              dy: point.y,
            },
          ],
          "Nudge selection",
        );
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpaceHeld(false);
    };
    const onBlur = () => setSpaceHeld(false);
    const onPaste = (event: ClipboardEvent) => {
      if (
        !document ||
        event.defaultPrevented ||
        isControlTarget(event.target) ||
        editingId ||
        editingConnectorId ||
        captureDraft
      )
        return;
      const files = Array.from(event.clipboardData?.files ?? []);
      const file =
        files[0] ??
        Array.from(event.clipboardData?.items ?? [])
          .find((item) => item.kind === "file")
          ?.getAsFile();
      if (file) {
        event.preventDefault();
        void importCapture(file);
        return;
      }
      const text = event.clipboardData?.getData("text/plain");
      if (text) {
        event.preventDefault();
        void pasteClipboard(text);
      }
    };
    const onCommand = (event: Event) => {
      const command = (event as CustomEvent<string>).detail;
      if (command === "search") setNavigationOpen(true);
      if (command === "fit-all") fitAll();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("paste", onPaste);
    window.addEventListener("vibe-canvas-command", onCommand);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("vibe-canvas-command", onCommand);
    };
  }, [
    apply,
    document,
    editingConnectorId,
    editingId,
    history,
    exportFigure,
    selected,
    selectedConnectors,
    captureDraft,
    zoom,
    pan,
  ]);

  const bounds = document ? selectionBounds(document.scene, selected) : null;
  const snappedPreview =
    drag?.kind === "move" && document
      ? snapSelection(
          document.scene,
          drag.ids,
          snap(drag.current.x - drag.start.x),
          snap(drag.current.y - drag.start.y),
          6 / zoom,
        )
      : null;
  const preview: Point = snappedPreview
    ? { x: snappedPreview.dx, y: snappedPreview.dy }
    : { x: 0, y: 0 };
  const resizePreview =
    drag?.kind === "resize"
      ? resizeBounds(
          drag.bounds,
          drag.start,
          drag.current,
          drag.handle,
          drag.preserveAspect,
          drag.fromCenter,
        )
      : null;
  const dropTarget: DropTarget | null =
    drag?.kind === "move" &&
    document &&
    isDragGesture(drag.start, drag.current, zoom)
      ? resolveCanvasDrop(document, drag.ids, drag.current)
      : null;
  const connectorPreview = (() => {
    if (!document || !drag) return null;
    if (drag.kind === "connector") {
      const end = resolveMagnetTarget(
        document,
        drag.current,
        drag.scopeId,
        14 / zoom,
      ) ?? {
        kind: "point" as const,
        ...pointInScope(document.scene, drag.scopeId, drag.current),
      };
      return routeConnector(
        document.scene,
        makeConnector({
          id: "connector-preview",
          name: "Connector preview",
          scopeId: drag.scopeId,
          start: drag.start,
          end,
        }),
      );
    }
    if (drag.kind === "reconnect") {
      const connector = document.scene.connectors[drag.connectorId];
      if (!connector) return null;
      const value = resolveMagnetTarget(
        document,
        drag.current,
        drag.scopeId,
        14 / zoom,
      ) ?? {
        kind: "point" as const,
        ...pointInScope(document.scene, drag.scopeId, drag.current),
      };
      return routeConnector(document.scene, {
        ...connector,
        [drag.endpoint]: value,
      });
    }
    return null;
  })();

  const commands = createEditorCommands({
    document,
    selected,
    apply,
    showStatus,
    setSelected,
  });

  const selectLayer = (id: string, additive: boolean) => {
    setSelectedConnectors([]);
    setSelected((current) =>
      additive ? [...new Set([...current, id])] : [id],
    );
  };

  const reparentLayers = async (
    ids: string[],
    targetId: string,
    position: "before" | "inside" | "after",
  ) => {
    if (!document) return;
    const ordered = topLevelIds(document, ids);
    const target = resolveLayerDrop(document, ordered, targetId, position);
    if (!target) {
      showStatus("That layer drop is not valid");
      return;
    }
    const parents = new Set(
      ordered.map((id) => document.scene.nodes[id].parentId),
    );
    const currentParentId =
      parents.size === 1
        ? document.scene.nodes[ordered[0]]?.parentId
        : undefined;
    if (parents.size === 1 && currentParentId === target.parentId) {
      const siblings = target.parentId
        ? document.scene.nodes[target.parentId].children
        : document.scene.rootIds;
      const nextOrder = reorderedSiblingOrder(siblings, ordered, target.index);
      if (nextOrder.every((id, index) => siblings[index] === id)) return;
      await apply(
        [
          {
            kind: "reorder",
            parentId: target.parentId,
            ids: ordered,
            index: target.index,
          },
        ],
        "Reorder layers",
      );
      return;
    }
    await apply(
      [
        {
          kind: "reparent",
          ids: ordered,
          parentId: target.parentId,
          index: target.index,
          preservePosition: true,
        },
      ],
      "Reparent layers",
    );
  };

  const connectSelectedNodes = async () => {
    if (!document || selected.length !== 2) {
      showStatus("Select exactly two nodes to connect");
      return;
    }
    const [startId, endId] = selected;
    const scopeId = connectorScopeForNode(document.scene, startId);
    if (connectorScopeForNode(document.scene, endId) !== scopeId) {
      showStatus("Selected nodes must share one drawing scope");
      return;
    }
    const id = crypto.randomUUID();
    const committed = await apply(
      [
        {
          kind: "createConnector",
          connector: makeConnector({
            id,
            name: `${document.scene.nodes[startId].name} to ${document.scene.nodes[endId].name}`,
            scopeId,
            start: { kind: "magnet", nodeId: startId, magnet: "east" },
            end: { kind: "magnet", nodeId: endId, magnet: "west" },
          }),
        },
      ],
      "Connect selected nodes",
    );
    if (committed) {
      setSelected([]);
      setSelectedConnectors([id]);
    }
  };

  const autoLayout = async (orientation: GraphOrientation) => {
    if (!document) return;
    const ids = selected.length
      ? topLevelIds(document, selected)
      : selectedConnectors.length === 1
        ? connectedComponentNodeIds(document.scene, selectedConnectors[0])
        : [];
    if (!ids.length) {
      showStatus("Select graph nodes or one connector to auto-layout");
      return;
    }
    try {
      const operations = planGraphLayout(document.scene, ids, { orientation });
      if (!operations.length) {
        showStatus("Graph is already arranged");
        return;
      }
      showStatus("Arranging graph…");
      await apply(
        operations,
        orientation === "left-to-right"
          ? "Auto-layout left to right"
          : "Auto-layout top to bottom",
      );
    } catch (error) {
      showStatus(error instanceof Error ? error.message : "Auto-layout failed");
    }
  };

  const deleteCurrentSelection = async () => {
    if (!document) return;
    if (selected.length) {
      const committed = await apply(
        [{ kind: "delete", ids: topLevelIds(document, selected) }],
        "Delete selection",
      );
      if (committed) setSelected([]);
      return;
    }
    if (selectedConnectors.length) {
      const committed = await apply(
        [{ kind: "deleteConnector", ids: selectedConnectors }],
        "Delete connectors",
      );
      if (committed) setSelectedConnectors([]);
    }
  };

  const beginTextEdit = (node: SceneNode) => {
    if (node.type === "Instance") {
      showStatus("Edit instance text through its component properties");
      return;
    }
    if (node.content.text === undefined) return;
    if (node.locked) {
      showStatus("Locked text cannot be edited");
      return;
    }
    setEditingId(node.id);
    setTextDraft(node.content.text);
    setTextPreviewHeight(node.height);
  };

  const finishTextEdit = (id: string, measuredHeight = textPreviewHeight) => {
    const node = document?.scene.nodes[id];
    if (!document || !node) {
      setEditingId(null);
      setTextPreviewHeight(0);
      return;
    }
    const growth = planTextGrowth(document, id, measuredHeight);
    const operations: SceneOperation[] = [];
    if (node.content.text !== textDraft) {
      operations.push({
        kind: "update",
        id,
        patch: { content: { text: textDraft } },
      });
    }
    operations.push(...growth.operations);
    if (operations.length) {
      void apply(
        operations,
        growth.delta ? "Edit text and reflow" : "Edit text",
      );
    }
    setEditingId(null);
    setTextPreviewHeight(0);
  };

  const cancelPointer = () => {
    setDrag(null);
    setGuides({});
  };

  const importCapture = async (file: File) => {
    if (!document) return;
    const generation = ++captureGeneration.current;
    const documentId = document.id;
    try {
      showStatus(`Preparing ${file.name}…`);
      const source = await prepareCaptureImport(file);
      if (
        generation !== captureGeneration.current ||
        documentId !== currentDocumentId.current
      )
        return;
      setCaptureDraft({ documentId, source, file });
      showStatus("Review capture before adding it to the canvas");
    } catch (error) {
      if (generation === captureGeneration.current)
        showStatus(error instanceof Error ? error.message : "Capture failed");
    }
  };

  const commitCapture = async (source: CaptureImport): Promise<boolean> => {
    if (
      !document ||
      !captureDraft ||
      captureDraft.documentId !== currentDocumentId.current
    )
      return false;
    try {
      const size = captureNodeSize(source.width, source.height);
      const viewport = canvasRef.current?.getBoundingClientRect();
      const x = snap(
        ((viewport?.width ?? 800) / 2 - pan.x) / zoom - size.width / 2,
      );
      const y = snap(
        ((viewport?.height ?? 600) / 2 - pan.y) / zoom - size.height / 2,
      );
      const nodeId = crypto.randomUUID();
      const result = await persistCapture(captureImportCopy(source), {
        id: nodeId,
        name: `${source.name} · source`,
        parentId: null,
        x,
        y,
        ...size,
      });
      if (result) {
        setSelected([nodeId]);
        setSelectedConnectors([]);
        setTool("select");
        setCaptureDraft(null);
        return true;
      }
    } catch (error) {
      showStatus(error instanceof Error ? error.message : "Capture failed");
    }
    return false;
  };

  const fitBounds = (rect: Rect | null) => {
    if (!rect) {
      showStatus("There is nothing to fit yet");
      return;
    }
    const viewport = canvasRef.current?.getBoundingClientRect();
    const width = viewport?.width || 800,
      height = viewport?.height || 600;
    const nextZoom = Math.max(
      0.01,
      Math.min(
        2.5,
        (width - 96) / Math.max(1, rect.width),
        (height - 128) / Math.max(1, rect.height),
      ),
    );
    setZoom(nextZoom);
    setPan({
      x: (width - rect.width * nextZoom) / 2 - rect.x * nextZoom,
      y: (height - rect.height * nextZoom) / 2 - rect.y * nextZoom,
    });
  };
  const navigationBounds = (nodeIds: string[], connectorIds: string[]) => {
    if (!document) return null;
    const rects = nodeIds.flatMap((id) =>
      document.scene.nodes[id] ? [nodeRect(document.scene, id)] : [],
    );
    connectorIds.forEach((id) => {
      const edge = document.scene.connectors[id];
      if (edge && connectorIsVisible(document.scene, edge))
        rects.push(routeConnector(document.scene, edge).bounds);
    });
    if (!rects.length) return null;
    const x = Math.min(...rects.map((rect) => rect.x)),
      y = Math.min(...rects.map((rect) => rect.y));
    return {
      x,
      y,
      width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
      height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
    };
  };
  const fitAll = () =>
    fitBounds(
      document
        ? navigationBounds(
            flatten(document)
              .filter((node) => {
                let current: SceneNode | undefined = node;
                while (current) {
                  if (current.hidden) return false;
                  current = current.parentId
                    ? document.scene.nodes[current.parentId]
                    : undefined;
                }
                return true;
              })
              .map((node) => node.id),
            Object.keys(document.scene.connectors),
          )
        : null,
    );
  const fitSelection = () =>
    fitBounds(navigationBounds(selected, selectedConnectors));
  const revealNode = (id: string) => {
    if (!document?.scene.nodes[id]) return;
    setSelected([id]);
    setSelectedConnectors([]);
    fitBounds(nodeRect(document.scene, id));
  };
  const centerView = (point: Point) => {
    const viewport = canvasRef.current?.getBoundingClientRect();
    setPan({
      x: (viewport?.width || 800) / 2 - point.x * zoom,
      y: (viewport?.height || 600) / 2 - point.y * zoom,
    });
  };
  const addReview = async (kind: "comment" | "uncertainty", text: string) => {
    if (!document || !text.trim()) return false;
    const id = crypto.randomUUID();
    const targetNodeId = selected.length === 1 ? selected[0] : undefined;
    const committed = await apply(
      (current) => {
        const target =
          targetNodeId && current.scene.nodes[targetNodeId]
            ? nodeRect(current.scene, targetNodeId)
            : null;
        return [
          {
            kind: "create",
            node: makeNode({
              id,
              type: "Text",
              name: kind === "comment" ? "Review comment" : "Uncertainty",
              x: target ? target.x + target.width + 24 : 160,
              y: target?.y ?? 160,
              width: 260,
              height: Math.max(88, 48 + Math.ceil(text.length / 30) * 18),
              content: { text: text.trim() },
              review: { kind, status: "open", targetNodeId },
              style: {
                fill: kind === "comment" ? "#e6f0ff" : "#fff0c7",
                color: "#26323f",
                borderColor: kind === "comment" ? "#7ab7ff" : "#e3ab45",
                borderWidth: 1,
                radius: 6,
                fontSize: 14,
              },
              layout: { padding: 12 },
            }),
            parentId: null,
          },
        ];
      },
      kind === "comment" ? "Add review comment" : "Mark uncertainty",
    );
    if (committed) setSelected([id]);
    return committed;
  };

  const startCaptureComparison = (alternativeId: string) => {
    const node = document?.scene.nodes[alternativeId];
    if (
      !node ||
      node.captureRole !== "alternative" ||
      !node.captureSourceId ||
      !document.scene.captureSources[node.captureSourceId]
    ) {
      showStatus("Select an alternative bound to a capture source");
      return;
    }
    setCaptureComparison({
      sourceId: node.captureSourceId,
      alternativeId,
      opacity: 0.5,
    });
  };

  const onCanvasWheel = (event: ReactWheelEvent) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      setZoom((value) =>
        Math.min(2.5, Math.max(0.01, value * Math.exp(-event.deltaY * 0.002))),
      );
    } else {
      setPan((value) => ({
        x: value.x - event.deltaX,
        y: value.y - event.deltaY,
      }));
    }
  };

  return {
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
    status,
    guides,
    canvasRef,
    bounds,
    preview,
    resizePreview,
    dropTarget,
    connectorPreview,
    captureComparison,
    loadDocument,
    error,
    loading,
    isSaving,
    connection,
    retry,
    runDocumentCommand,
    apply,
    history,
    exportFigure,
    importCapture,
    importCaptureFiles: (files: File[]) => {
      if (files.length !== 1) {
        showStatus("Drop or paste one image or PDF at a time");
        return;
      }
      void importCapture(files[0]);
    },
    captureDraft,
    commitCapture,
    cancelCapture: () => {
      captureGeneration.current++;
      setCaptureDraft(null);
    },
    editSelectedCapture: () => {
      const node = selected[0] ? document?.scene.nodes[selected[0]] : undefined;
      const source = node?.captureSourceId
        ? document?.scene.captureSources[node.captureSourceId]
        : undefined;
      if (document && source)
        setCaptureDraft({ documentId: document.id, source });
      else showStatus("Select a captured image to adjust");
    },
    navigationOpen,
    setNavigationOpen,
    commandPaletteOpen,
    setCommandPaletteOpen,
    fitAll,
    fitSelection,
    revealNode,
    centerView,
    addReview,
    followAgentFocus,
    setFollowAgentFocus,
    focusError,
    onCanvasPointerDown,
    onNodePointerDown,
    onPointerMove,
    finishPointer,
    startResize,
    startConnector,
    startReconnect,
    cancelPointer,
    onCanvasWheel,
    ...commands,
    deleteSelection: deleteCurrentSelection,
    selectLayer,
    selectConnector,
    reparentLayers,
    connectSelectedNodes,
    autoLayout,
    copySelection,
    cutSelection,
    pasteClipboard,
    beginTextEdit,
    finishTextEdit,
    beginConnectorLabelEdit,
    finishConnectorLabelEdit,
    cancelTextEdit: () => {
      setEditingId(null);
      setTextPreviewHeight(0);
    },
    updateTextDraft: (value: string, height?: number) => {
      setTextDraft(value);
      if (height !== undefined) setTextPreviewHeight(height);
    },
    updateConnectorLabelDraft: setConnectorLabelDraft,
    cancelConnectorLabelEdit: () => setEditingConnectorId(null),
    chooseTool: setTool,
    startCaptureComparison,
    stopCaptureComparison: () => setCaptureComparison(null),
    setCaptureComparisonOpacity: (opacity: number) =>
      setCaptureComparison((current) =>
        current
          ? { ...current, opacity: Math.min(1, Math.max(0, opacity)) }
          : null,
      ),
    zoomOut: () => setZoom((value) => Math.max(0.01, value - 0.1)),
    resetZoom: () => setZoom(0.78),
    zoomIn: () => setZoom((value) => Math.min(2.5, value + 0.1)),
  };
}

export type EditorSession = ReturnType<typeof useEditorSession>;

function isControlTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(
      target.closest(
        'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="slider"], [role="tab"], [role="button"], [role="menuitem"], [role="listbox"]',
      ),
    )
  );
}
