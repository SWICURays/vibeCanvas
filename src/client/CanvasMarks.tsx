import { Copy, RefreshCw, Scan, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { CanvasMark } from "../shared/canvas-marks.js";
import type { DocumentView, Rect } from "../shared/types.js";
import { normalizedRect, type Point } from "./editor-geometry.js";
import type { CanvasMarkBasis, CanvasMarksSession } from "./canvas-marks.js";
import { ToolButton } from "./editor-ui.js";
import "./canvas-marks.css";

type Corner = "nw" | "ne" | "sw" | "se";
interface MarkGesture {
  basis: CanvasMarkBasis;
  start: Point;
  current: Point;
  mode: "draw" | "move" | Corner;
  original?: Rect;
  pointerId: number;
}

export function markGestureRect(gesture: Pick<MarkGesture, "mode" | "start" | "current" | "original">): Rect {
  const { mode, start, current, original } = gesture;
  if (mode === "draw" || !original) return normalizedRect(start, current);
  const dx = current.x - start.x, dy = current.y - start.y;
  if (mode === "move") return { ...original, x: original.x + dx, y: original.y + dy };
  const moving = {
    x: (mode.endsWith("w") ? original.x : original.x + original.width) + dx,
    y: (mode.startsWith("n") ? original.y : original.y + original.height) + dy,
  };
  const fixed = {
    x: mode.endsWith("w") ? original.x + original.width : original.x,
    y: mode.startsWith("n") ? original.y + original.height : original.y,
  };
  return normalizedRect(fixed, moving);
}

export function useCanvasMarkGesture({
  document, marks, enabled, pan, zoom, canvasRef, spaceHeld,
}: {
  document: DocumentView | null;
  marks: CanvasMarksSession;
  enabled: boolean;
  pan: Point;
  zoom: number;
  canvasRef: RefObject<HTMLDivElement | null>;
  spaceHeld: boolean;
}) {
  const [gesture, setGesture] = useState<MarkGesture | null>(null);
  const liveGesture = useRef<MarkGesture | null>(null);
  const change = (next: MarkGesture | null) => { liveGesture.current = next; setGesture(next); };
  const cancel = () => change(null);
  const point = (event: { clientX: number; clientY: number }): Point => {
    const viewport = canvasRef.current!.getBoundingClientRect();
    return { x: (event.clientX - viewport.left - pan.x) / zoom, y: (event.clientY - viewport.top - pan.y) / zoom };
  };
  useEffect(() => { cancel(); }, [document?.id, enabled]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return {
    preview: gesture ? markGestureRect(gesture) : null,
    cancel,
    onPointerDownCapture: (event: ReactPointerEvent) => {
      if (!enabled || event.button !== 0 || spaceHeld || event.altKey) return;
      // A marking gesture never reaches node move, resize, text or connector handlers.
      event.preventDefault(); event.stopPropagation();
      if (liveGesture.current) return;
      const basis = marks.basis();
      if (!basis || document?.archivedAt || !canvasRef.current) return;
      const target = event.target instanceof Element ? event.target : null;
      const existing = target?.closest("[data-canvas-mark]")?.getAttribute("data-canvas-mark");
      const own = marks.state?.marks.find((mark) => mark.id === existing && mark.actor === "ui");
      const handle = target?.closest("[data-mark-handle]")?.getAttribute("data-mark-handle") as Corner | null;
      const mode = own ? handle ?? "move" : "draw";
      const start = point(event);
      canvasRef.current.setPointerCapture(event.pointerId);
      change({ basis, start, current: start, mode, original: own?.rect, pointerId: event.pointerId });
    },
    onPointerMoveCapture: (event: ReactPointerEvent) => {
      const active = liveGesture.current;
      if (!active || active.pointerId !== event.pointerId) return;
      event.preventDefault(); event.stopPropagation();
      change({ ...active, current: point(event) });
    },
    onPointerUpCapture: (event: ReactPointerEvent) => {
      const active = liveGesture.current;
      if (!active || active.pointerId !== event.pointerId) return;
      event.preventDefault(); event.stopPropagation();
      const rect = markGestureRect({ ...active, current: point(event) });
      cancel();
      if (rect.width * zoom < 4 || rect.height * zoom < 4) return;
      void marks.place(rect, active.basis);
    },
    onPointerCancelCapture: (event: ReactPointerEvent) => {
      if (!liveGesture.current || liveGesture.current.pointerId !== event.pointerId) return;
      event.stopPropagation(); cancel();
    },
  };
}

export function CanvasMarkOverlay({ document, marks, preview, enabled, zoom }: {
  document: DocumentView; marks: CanvasMarksSession; preview: Rect | null; enabled: boolean; zoom: number;
}) {
  const rectangles: Array<{ mark?: CanvasMark; rect: Rect }> = (marks.state?.marks ?? [])
    .filter((mark) => !(preview && mark.actor === "ui"))
    .map((mark) => ({ mark, rect: mark.rect }));
  if (preview) rectangles.push({ rect: preview });
  return <>{rectangles.map(({ mark, rect }) => {
    const actor = mark?.actor ?? "ui";
    const stale = Boolean(mark && mark.documentRevision !== document.revision);
    const label = mark ? (actor === "ui" ? "Your mark" : "Agent mark") : "New mark";
    return (
      <div
        key={mark?.id ?? "draft"}
        className={"canvas-mark actor-" + actor + (stale ? " is-stale" : "") + (!mark ? " is-draft" : "") + (enabled && actor === "ui" ? " is-editable" : "")}
        data-canvas-mark={mark?.id}
        data-testid={mark ? "canvas-mark-" + actor : "canvas-mark-preview"}
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, "--mark-scale": 1 / zoom } as CSSProperties}
        aria-label={label + (stale ? " · older revision" : "")}
      >
        <span className="canvas-mark-label">{label}{mark ? " · r" + mark.documentRevision : ""}{stale ? " · changed" : ""}</span>
        {enabled && actor === "ui" && mark && !marks.saving && (["nw", "ne", "sw", "se"] as Corner[]).map((corner) =>
          <span key={corner} aria-hidden="true" data-mark-handle={corner} className={"canvas-mark-handle mark-" + corner} />,
        )}
      </div>
    );
  })}</>;
}

export function CanvasMarkControls({ document, marks, enabled, activate, selection, preview }: {
  document: DocumentView; marks: CanvasMarksSession; enabled: boolean; activate: () => void; selection: Rect | null; preview: Rect | null;
}) {
  const own = marks.state?.marks.find((mark) => mark.actor === "ui");
  const reply = marks.state?.marks.find((mark) => mark.actor === "mcp");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const [geometry, setGeometry] = useState<Rect>({ x: 0, y: 0, width: 200, height: 120 });
  useEffect(() => {
    setCopied(false); setCopyError("");
    if (own) setGeometry(own.rect);
  }, [own?.id, own?.updatedAt, document.id]);
  const summaryMark = own ?? reply;
  if (!enabled) return own || reply ? (
    <button className="canvas-mark-summary" onClick={activate}>
      <span className={own ? "mark-dot" : "agent-mark-dot"} />{(own ? "Your mark · r" : "Agent mark · r") + summaryMark!.documentRevision}
      {summaryMark!.documentRevision !== document.revision ? " · canvas changed" : ""}
    </button>
  ) : null;
  const disabled = marks.loading || marks.saving || Boolean(document.archivedAt) || !marks.state;
  const status = preview ? "Release to share this area"
    : marks.saving ? "Sharing mark…"
      : marks.loading ? "Reading marks…"
        : own ? own.documentRevision === document.revision ? "Shared · revision " + own.documentRevision : "Canvas changed since revision " + own.documentRevision
          : "Drag a red rectangle over the area you mean";
  const copy = async () => {
    if (!own) return;
    try {
      await navigator.clipboard.writeText('In Vibe Canvas, read_canvas_context with documentId "' + document.id + '" and markId "' + own.id + '". This is the area I mean (captured at revision ' + own.documentRevision + ").");
      setCopied(true); setCopyError("");
    } catch { setCopyError("Clipboard unavailable. Say “where I marked” in your Canvas task."); }
  };
  return (
    <aside className="canvas-mark-controls" aria-label="Point here">
      <div className="canvas-mark-heading">
        <strong><span className="mark-dot" />Point here</strong>
        <span>Review only · never exported</span>
      </div>
      <p role="status">{status}</p>
      <div className="canvas-mark-actions">
        <button disabled={disabled || !selection} onClick={() => selection && void marks.place(selection)}><Scan size={14} />Mark selection</button>
        <ToolButton label={copied ? "Reference copied" : "Copy mark reference"} disabled={!own || marks.saving} onClick={() => void copy()}><Copy size={14} /></ToolButton>
        <ToolButton label="Clear your mark" disabled={disabled || !own} onClick={() => own && void marks.clear(own.id)}><Trash2 size={14} /></ToolButton>
      </div>
      {own && <details className="canvas-mark-adjust">
        <summary>Adjust area</summary>
        <form onSubmit={(event) => { event.preventDefault(); void marks.place(geometry); }}>
          <div className="canvas-mark-fields">
            {(["x", "y", "width", "height"] as const).map((field) => <label key={field}>
              {({ x: "X", y: "Y", width: "Width", height: "Height" })[field]}
              <input aria-label={"Mark " + field} type="number" step="any" required min={field === "width" || field === "height" ? 1 : undefined} value={geometry[field]} onChange={(event) => setGeometry((value) => ({ ...value, [field]: Number(event.target.value) }))} />
            </label>)}
          </div>
          <button disabled={disabled} type="submit">Mark current canvas</button>
        </form>
      </details>}
      {reply && <div className="canvas-mark-reply">
        <span className="agent-mark-dot" />Agent mark · r{reply.documentRevision}{reply.documentRevision !== document.revision ? " · canvas changed" : ""}
        <ToolButton label="Clear agent mark" disabled={disabled} onClick={() => void marks.clear(reply.id)}><Trash2 size={13} /></ToolButton>
      </div>}
      {(marks.error || copyError) && <div className="canvas-mark-error" role="alert">
        <span>{marks.error || copyError}</span>
        {marks.error && <button onClick={() => void marks.refresh()}><RefreshCw size={13} />Reload marks</button>}
      </div>}
      <small>Say “where I marked…” in your session. Escape returns to editing.</small>
    </aside>
  );
}
