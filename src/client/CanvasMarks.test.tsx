// @vitest-environment jsdom
import { act, createElement, type PointerEvent as ReactPointerEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyScene } from "../domain/scene.js";
import { SCENE_SCHEMA_VERSION, type DocumentView } from "../shared/types.js";
import type { CanvasMark } from "../shared/canvas-marks.js";
import type { CanvasMarkBasis, CanvasMarksSession } from "./canvas-marks.js";
import { CanvasMarkControls, CanvasMarkOverlay, markGestureRect, useCanvasMarkGesture } from "./CanvasMarks.js";

const original = { x: 10, y: 20, width: 50, height: 30 };
const documentView: DocumentView = { id: "A", name: "A", revision: 3, schemaVersion: SCENE_SCHEMA_VERSION,
  createdAt: "2026-09-15T00:00:00Z", updatedAt: "2026-09-15T00:00:00Z", scene: emptyScene(), undo: [], redo: [] };
const own: CanvasMark = { id: "human-mark", actor: "ui", documentId: "A", documentRevision: 3,
  rect: original, createdAt: "2026-09-15T00:00:00Z", updatedAt: "2026-09-15T00:00:00Z", nodeIds: [], imageSha256: "a".repeat(64) };

// Dense geometry controls are permanent only while this gesture owner supplies
// world-coordinate draw/move/resize plans to the sidecar CAS mutation path.
describe("mark gesture geometry", () => {
  it("normalizes reverse draws and translates moves without changing size", () => {
    expect(markGestureRect({ mode: "draw", start: { x: 100, y: 90 }, current: { x: -10, y: -20 } })).toEqual({ x: -10, y: -20, width: 110, height: 110 });
    expect(markGestureRect({ mode: "move", original, start: { x: 15, y: 25 }, current: { x: 0, y: 40 } })).toEqual({ x: -5, y: 35, width: 50, height: 30 });
    expect(original).toEqual({ x: 10, y: 20, width: 50, height: 30 });
  });
  it.each([
    ["nw", { x: -5, y: -5, width: 65, height: 55 }],
    ["ne", { x: 10, y: -5, width: 35, height: 55 }],
    ["sw", { x: -5, y: 20, width: 65, height: 5 }],
    ["se", { x: 10, y: 20, width: 35, height: 5 }],
  ] as const)("keeps the opposite corner fixed for %s resizing", (mode, expected) => {
    expect(markGestureRect({ mode, original, start: { x: 0, y: 0 }, current: { x: -15, y: -25 } })).toEqual(expected);
  });
  it("normalizes a resize dragged past its opposite corner", () => {
    expect(markGestureRect({ mode: "se", original, start: { x: 60, y: 50 }, current: { x: -10, y: 0 } })).toEqual({ x: -10, y: 0, width: 20, height: 20 });
  });
});

let root: Root, host: HTMLDivElement, viewport: HTMLDivElement;
let gestures: ReturnType<typeof useCanvasMarkGesture>;
let marks: CanvasMarksSession;
let currentDocument: DocumentView, enabled: boolean, capturedBasis: CanvasMarkBasis;
function Harness() {
  gestures = useCanvasMarkGesture({ document: currentDocument, marks, enabled,
    pan: { x: 10, y: 20 }, zoom: 2, canvasRef: { current: viewport }, spaceHeld: false });
  return createElement(CanvasMarkOverlay, { document: currentDocument, marks, preview: gestures.preview, enabled, zoom: 2 });
}
async function render() { await act(async () => { root.render(createElement(Harness)); }); }
function pointer(x: number, y: number, target: Element = viewport, pointerId = 1): ReactPointerEvent {
  return { clientX: x, clientY: y, pointerId, button: 0, altKey: false, target,
    preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as ReactPointerEvent;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); viewport = document.createElement("div");
  document.body.append(host, viewport); root = createRoot(host);
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({ x: 50, y: 60, left: 50, top: 60, right: 550, bottom: 460, width: 500, height: 400, toJSON: () => ({}) });
  viewport.setPointerCapture = vi.fn();
  currentDocument = documentView; enabled = true;
  capturedBasis = { documentId: "A", documentRevision: 3, version: 2 };
  marks = { state: { documentId: "A", documentRevision: 3, version: 2, marks: [own] },
    error: null, loading: false, saving: false, refresh: vi.fn().mockResolvedValue(undefined),
    basis: vi.fn(() => capturedBasis), place: vi.fn().mockResolvedValue(true), clear: vi.fn().mockResolvedValue(true) };
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove(); viewport.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it("retains agent identity and stale status when only the agent's mark remains", async () => {
  marks.state = { documentId: "A", documentRevision: 3, version: 4,
    marks: [{ ...own, actor: "mcp", documentRevision: 2 }] };
  await act(async () => { root.render(createElement(CanvasMarkControls, {
    document: documentView, marks, enabled: false, activate: vi.fn(), selection: null, preview: null,
  })); });
  expect(host.querySelector(".agent-mark-dot")).not.toBeNull();
  expect(host.querySelector(".mark-dot")).toBeNull();
  expect(host.textContent).toContain("Agent mark · r2 · canvas changed");
});

describe("mounted canvas-mark gestures", () => {
  it("maps reverse screen drags through pan/zoom and sends the pointerdown basis unchanged", async () => {
    await render();
    const startBasis = capturedBasis;
    const down = pointer(260, 280);
    await act(async () => { gestures.onPointerDownCapture(down); });
    expect(down.stopPropagation).toHaveBeenCalled(); expect(down.preventDefault).toHaveBeenCalled();
    expect(viewport.setPointerCapture).toHaveBeenCalledWith(1);
    currentDocument = { ...documentView, revision: 4 }; capturedBasis = { documentId: "A", documentRevision: 4, version: 5 };
    await render();
    await act(async () => { gestures.onPointerMoveCapture(pointer(160, 140)); });
    expect(gestures.preview).toEqual({ x: 50, y: 30, width: 50, height: 70 });
    expect(host.querySelector('[data-testid="canvas-mark-preview"]')).not.toBeNull();
    await act(async () => { gestures.onPointerUpCapture(pointer(160, 140)); });
    expect(marks.place).toHaveBeenCalledExactlyOnceWith({ x: 50, y: 30, width: 50, height: 70 }, startBasis);
    expect(gestures.preview).toBeNull();
  });

  it("moves the human mark in world space and never turns an agent mark into an editable human rectangle", async () => {
    await render();
    const target = host.querySelector('[data-canvas-mark="human-mark"]')!;
    await act(async () => { gestures.onPointerDownCapture(pointer(100, 140, target)); });
    await act(async () => { gestures.onPointerUpCapture(pointer(140, 160, target)); });
    expect(marks.place).toHaveBeenCalledExactlyOnceWith({ x: 30, y: 30, width: 50, height: 30 }, capturedBasis);
    marks = { ...marks, state: { ...marks.state!, marks: [own, { ...own, id: "agent-mark", actor: "mcp" }] } };
    await render();
    expect(host.querySelector('[data-canvas-mark="agent-mark"] [data-mark-handle]')).toBeNull();
    expect(host.querySelectorAll('[data-canvas-mark="human-mark"] [data-mark-handle]')).toHaveLength(4);
  });

  it("cancels a gesture on document switch or Escape, with no mutation", async () => {
    await render();
    await act(async () => { gestures.onPointerDownCapture(pointer(260, 280)); });
    currentDocument = { ...documentView, id: "B" }; await render();
    await act(async () => { gestures.onPointerUpCapture(pointer(160, 140)); });
    expect(marks.place).not.toHaveBeenCalled(); expect(gestures.preview).toBeNull();
    currentDocument = documentView; await render();
    await act(async () => { gestures.onPointerDownCapture(pointer(260, 280)); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    await act(async () => { gestures.onPointerUpCapture(pointer(160, 140)); });
    expect(marks.place).not.toHaveBeenCalled(); expect(gestures.preview).toBeNull();
  });

  it("ignores another pointer's motion/up and tiny accidental draws", async () => {
    await render();
    await act(async () => { gestures.onPointerDownCapture(pointer(260, 280)); });
    await act(async () => { gestures.onPointerMoveCapture(pointer(160, 140, viewport, 2)); gestures.onPointerUpCapture(pointer(160, 140, viewport, 2)); });
    expect(gestures.preview).toEqual({ x: 100, y: 100, width: 0, height: 0 });
    expect(marks.place).not.toHaveBeenCalled();
    await act(async () => { gestures.onPointerUpCapture(pointer(262, 282)); });
    expect(marks.place).not.toHaveBeenCalled(); expect(gestures.preview).toBeNull();
  });

  it("does not let a second pointer replace the first pointer's active gesture", async () => {
    await render();
    await act(async () => { gestures.onPointerDownCapture(pointer(260, 280)); });
    await act(async () => { gestures.onPointerDownCapture(pointer(120, 160, viewport, 2)); });
    expect(gestures.preview).toEqual({ x: 100, y: 100, width: 0, height: 0 });
    expect(viewport.setPointerCapture).toHaveBeenCalledExactlyOnceWith(1);
    await act(async () => { gestures.onPointerUpCapture(pointer(160, 140)); });
    expect(marks.place).toHaveBeenCalledExactlyOnceWith({ x: 50, y: 30, width: 50, height: 70 }, capturedBasis);
  });

  it("cancels only when the cancellation belongs to the active pointer", async () => {
    await render();
    await act(async () => { gestures.onPointerDownCapture(pointer(260, 280)); });
    await act(async () => { gestures.onPointerMoveCapture(pointer(160, 140)); });
    await act(async () => { gestures.onPointerCancelCapture(pointer(120, 160, viewport, 2)); });
    expect(gestures.preview).toEqual({ x: 50, y: 30, width: 50, height: 70 });
    expect(marks.place).not.toHaveBeenCalled();
    await act(async () => { gestures.onPointerCancelCapture(pointer(160, 140)); });
    expect(gestures.preview).toBeNull();
    await act(async () => { gestures.onPointerUpCapture(pointer(160, 140)); });
    expect(marks.place).not.toHaveBeenCalled();
  });
});
