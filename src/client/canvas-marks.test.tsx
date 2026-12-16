// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyScene } from "../domain/scene.js";
import { SCENE_SCHEMA_VERSION, type DocumentView } from "../shared/types.js";
import type { CanvasMarkState } from "../shared/canvas-marks.js";
import { request } from "./api.js";
import { useCanvasMarks } from "./canvas-marks.js";

vi.mock("./api.js", () => ({ request: vi.fn() }));

class Events extends EventTarget {
  static instances: Events[] = [];
  closed = false;
  constructor(readonly url: string) { super(); Events.instances.push(this); }
  close() { this.closed = true; }
  emit(name: string, data = "") { this.dispatchEvent(new MessageEvent(name, { data })); }
}

function fixture(id = "A", revision = 3): DocumentView {
  return { id, name: id, revision, schemaVersion: SCENE_SCHEMA_VERSION,
    createdAt: "2026-09-15T00:00:00Z", updatedAt: "2026-09-15T00:00:00Z",
    scene: emptyScene(), undo: [], redo: [] };
}
function state(documentId = "A", version = 2, documentRevision = 3): CanvasMarkState {
  return { documentId, version, documentRevision, marks: [] };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const rect = { x: 10, y: 20, width: 100, height: 60 };
let session: ReturnType<typeof useCanvasMarks>;
let root: Root, host: HTMLDivElement;
function Harness({ document }: { document: DocumentView | null }) {
  session = useCanvasMarks(document);
  return createElement("output", null, session.error);
}
async function render(document: DocumentView | null = fixture()) {
  await act(async () => { root.render(createElement(Harness, { document })); });
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", Events);
  vi.clearAllMocks(); Events.instances = [];
  vi.mocked(request).mockResolvedValue(state());
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

// Permanent mounted-owner controls. These complement server CAS/image evidence:
// they prove which basis, document and failure state the client actually retains.
describe("mounted canvas-mark session", () => {
  it("keeps the exact captured revision/version basis across newer scene and mark updates", async () => {
    await render();
    const captured = session.basis();
    expect(captured).toEqual({ documentId: "A", documentRevision: 3, version: 2 });
    await render(fixture("A", 4));
    await act(async () => { Events.instances[0].emit("mark", JSON.stringify(state("A", 5, 4))); });
    expect(session.basis()).toEqual({ documentId: "A", documentRevision: 4, version: 5 });
    vi.mocked(request).mockRejectedValueOnce(new Error("Revision conflict: the captured basis is stale")).mockResolvedValueOnce(state("A", 5, 4));
    await act(async () => { expect(await session.place(rect, captured)).toBe(false); });
    const write = vi.mocked(request).mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(write[0]).toBe("/api/documents/A/marks");
    expect(JSON.parse(String(write[1]!.body))).toEqual({ rect, expectedVersion: 2, expectedDocumentRevision: 3 });
    expect(session.state).toEqual(state("A", 5, 4));
    expect(session.error).toContain("captured basis is stale");
  });

  it("ignores stale reads and lower-version events after an acknowledged mark write", async () => {
    await render();
    const oldRead = deferred<CanvasMarkState>();
    vi.mocked(request).mockReturnValueOnce(oldRead.promise);
    let refreshing!: Promise<void>;
    await act(async () => { refreshing = session.refresh(); });
    vi.mocked(request).mockResolvedValueOnce(state("A", 4));
    await act(async () => { expect(await session.place(rect)).toBe(true); });
    await act(async () => { oldRead.resolve(state("A", 2)); await refreshing; });
    await act(async () => { Events.instances[0].emit("mark", JSON.stringify(state("A", 3))); });
    expect(session.state?.version).toBe(4);
  });

  it("cancels an old document basis and ignores its delayed read/write responses after switching", async () => {
    await render();
    const captured = session.basis();
    const oldWrite = deferred<CanvasMarkState>(), oldRead = deferred<CanvasMarkState>();
    vi.mocked(request).mockReturnValueOnce(oldWrite.promise).mockReturnValueOnce(oldRead.promise).mockResolvedValueOnce(state("B", 7, 8));
    let writing!: Promise<boolean>, reading!: Promise<void>;
    await act(async () => { writing = session.place(rect); reading = session.refresh(); });
    await render(fixture("B", 8));
    expect(session.state).toEqual(state("B", 7, 8));
    const calls = vi.mocked(request).mock.calls.length;
    await act(async () => { expect(await session.place(rect, captured)).toBe(false); });
    expect(request).toHaveBeenCalledTimes(calls);
    await act(async () => { oldRead.resolve(state("A", 9)); oldWrite.resolve(state("A", 10)); await reading; await writing; });
    expect(session.state).toEqual(state("B", 7, 8));
    expect(session.error).toBeNull(); expect(session.saving).toBe(false);
  });

  it("does not send overlapping mutations or replay an uncertain write during readback", async () => {
    await render();
    const writing = deferred<CanvasMarkState>();
    vi.mocked(request).mockReturnValueOnce(writing.promise).mockResolvedValueOnce(state("A", 3));
    let first!: Promise<boolean>;
    await act(async () => {
      first = session.place(rect);
      expect(await session.place({ ...rect, x: 500 })).toBe(false);
    });
    expect(session.saving).toBe(true); expect(session.basis()).toBeNull();
    await act(async () => { writing.reject(new Error("Timed out; the mark may have completed")); expect(await first).toBe(false); });
    expect(vi.mocked(request).mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
    expect(session.state?.version).toBe(3);
    expect(session.error).toContain("may have completed"); expect(session.saving).toBe(false);
  });

  it("keeps the failed-write error if its readback also fails and releases saving state", async () => {
    await render();
    vi.mocked(request).mockRejectedValueOnce(new Error("Cannot confirm mark write")).mockRejectedValueOnce(new Error("Readback offline"));
    await act(async () => { expect(await session.clear("known-mark")).toBe(false); });
    expect(session.error).toBe("Cannot confirm mark write");
    expect(session.state?.version).toBe(2); expect(session.saving).toBe(false);
  });

  it("does not erase a failed local mark on successful background reconnect or focus refresh", async () => {
    await render();
    vi.mocked(request).mockRejectedValueOnce(new Error("Revision conflict: mark was not saved")).mockResolvedValue(state("A", 3));
    await act(async () => { expect(await session.place(rect)).toBe(false); });
    expect(session.error).toBe("Revision conflict: mark was not saved");
    await act(async () => { Events.instances[0].emit("ready"); });
    expect(session.error).toBe("Revision conflict: mark was not saved");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(session.error).toBe("Revision conflict: mark was not saved");
    expect(session.state?.version).toBe(3);
  });

  it("reports an initial read failure without inventing a usable mark basis, then explicitly recovers", async () => {
    vi.mocked(request).mockRejectedValueOnce(new Error("Mark service offline"));
    await render();
    expect(session.state).toBeNull(); expect(session.basis()).toBeNull();
    expect(session.error).toBe("Mark service offline"); expect(session.loading).toBe(false);
    vi.mocked(request).mockResolvedValueOnce(state());
    await act(async () => { await session.refresh(); });
    expect(session.error).toBeNull(); expect(session.basis()?.version).toBe(2);
  });
});
