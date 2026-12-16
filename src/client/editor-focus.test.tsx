// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyScene } from "../domain/scene.js";
import { makeNode, SCENE_SCHEMA_VERSION, type DocumentView } from "../shared/types.js";
import { api } from "./api.js";
import { useDocumentSession } from "./document-session.js";
import { useEditorSession } from "./editor-session.js";

vi.mock("./document-session.js", () => ({ useDocumentSession: vi.fn() }));
vi.mock("./api.js", () => ({ api: { getFocus: vi.fn(), setFocus: vi.fn() } }));

type Focus = NonNullable<Awaited<ReturnType<typeof api.getFocus>>>;
class Events extends EventTarget {
  static instances: Events[] = [];
  constructor(readonly url: string) { super(); Events.instances.push(this); }
  close() {}
  ready() { this.dispatchEvent(new MessageEvent("ready", { data: "{}" })); }
  focus(value: Focus) { this.dispatchEvent(new MessageEvent("focus", { data: JSON.stringify(value) })); }
}

function fixture(id: string): DocumentView {
  const scene = emptyScene();
  const nodeId = `${id}-node`;
  scene.nodes[nodeId] = makeNode({ id: nodeId, type: "Shape", name: nodeId, width: 100, height: 80 });
  scene.rootIds = [nodeId];
  return { id, name: id, revision: 1, schemaVersion: SCENE_SCHEMA_VERSION, scene, undo: [], redo: [], createdAt: "now", updatedAt: "now" };
}

let root: Root;
let host: HTMLDivElement;
let session: ReturnType<typeof useEditorSession>;
let projection: ReturnType<typeof useDocumentSession>;
let opened: ReturnType<typeof vi.fn<(event: Event) => void>>;
function Harness() {
  session = useEditorSession();
  return createElement("output", null, session.document?.id ?? "Project Home");
}
async function mount(document: DocumentView | null = fixture("A")) {
  projection.document = document;
  await act(async () => { root.render(createElement(Harness)); });
}
async function showDocument(id: string) {
  projection = { ...projection, document: fixture(id) };
  await act(async () => { root.render(createElement(Harness)); });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", Events);
  Events.instances = [];
  vi.mocked(api.getFocus).mockResolvedValue(null);
  vi.mocked(api.setFocus).mockImplementation(async (documentId, nodeIds) => ({ runtimeId: "first-runtime", documentId, nodeIds, actor: "ui", sequence: 2 }));
  projection = {
    document: fixture("A"), status: "Saved", error: null, loading: false,
    isSaving: false, connection: "connected", loadDocument: vi.fn(), retry: vi.fn(),
    apply: vi.fn(), history: vi.fn(), exportFigure: vi.fn(), importCapture: vi.fn(), showStatus: vi.fn(), runDocumentCommand: vi.fn(),
  };
  vi.mocked(useDocumentSession).mockImplementation(() => projection);
  opened = vi.fn<(event: Event) => void>();
  window.addEventListener("vibe-canvas-open", opened);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  window.removeEventListener("vibe-canvas-open", opened);
  host.remove();
  vi.unstubAllGlobals();
});

// Reconnect regression at the mounted editor owner. The document projection
// controls navigation timing; the real shared event transport and editor hook
// own ready handling, the public open event, selection intent, and node focus.
// Retire when a replacement focus owner provides equivalent lifecycle evidence.
describe("editor focus reconnect", () => {
  it("keeps zoom independent between page identities and clears the old selection", async () => {
    await mount(fixture("viewport-first"));
    await act(async () => { session.zoomIn(); session.selectLayer("viewport-first-node", false); });
    expect(session.zoom).toBeCloseTo(.88);
    await showDocument("viewport-second");
    expect(session.zoom).toBeCloseTo(.78); expect(session.selected).toEqual([]);
    await act(async () => session.zoomOut());
    await showDocument("viewport-first");
    expect(session.zoom).toBeCloseTo(.88);
  });
  it.each(["A", null])("opens the latest global agent focus after ready while current document is %s", async (current) => {
    await mount(current ? fixture(current) : null);
    const focus: Focus = { runtimeId: "first-runtime", documentId: "B", nodeIds: ["B-node"], actor: "mcp", sequence: 7 };
    vi.mocked(api.getFocus).mockImplementation(async (id) => id ? null : focus);
    await act(async () => { Events.instances[0].ready(); });
    expect(api.getFocus).toHaveBeenLastCalledWith();
    expect(opened).toHaveBeenCalledTimes(1);
    expect((opened.mock.calls[0][0] as CustomEvent<string>).detail).toBe("B");
    // The router owns opening; reflect its B projection to verify pending focus
    // survives the editor's document reset and does not echo a human write.
    await showDocument("B");
    expect(session.document?.id).toBe("B");
    expect(session.selected).toEqual(["B-node"]);
    expect(api.setFocus).not.toHaveBeenCalled();
  });

  it.each(["document switch", "selection intent"])("does not let a late ready read override a newer human %s", async (action) => {
    await mount();
    let resolve!: (focus: Focus) => void;
    const pending = new Promise<Focus>((done) => { resolve = done; });
    vi.mocked(api.getFocus).mockImplementation((id) => id ? Promise.resolve(null) : pending);
    await act(async () => { Events.instances[0].ready(); });
    expect(api.getFocus).toHaveBeenLastCalledWith();
    if (action === "document switch") await showDocument("C");
    else await act(async () => { session.selectLayer("A-node", false); });
    await act(async () => { resolve({ runtimeId: "first-runtime", documentId: "B", nodeIds: ["B-node"], actor: "mcp", sequence: 99 }); });
    expect(opened).not.toHaveBeenCalled();
    expect(session.document?.id).toBe(action === "document switch" ? "C" : "A");
    expect(session.selected).toEqual(action === "document switch" ? [] : ["A-node"]);
  });

  it.each([1, 7])("ignores observed sequence %i after human navigation, but accepts a new runtime at sequence one", async (sequence) => {
    await mount();
    let latest: Focus = { runtimeId: "first-runtime", documentId: "B", nodeIds: ["B-node"], actor: "mcp", sequence };
    vi.mocked(api.getFocus).mockImplementation(async (id) => id ? null : latest);
    await act(async () => { Events.instances[0].ready(); });
    expect((opened.mock.calls[0][0] as CustomEvent<string>).detail).toBe("B");
    await showDocument("B");
    await showDocument("C");
    opened.mockClear();
    await act(async () => { Events.instances[0].ready(); });
    expect(opened).not.toHaveBeenCalled();
    expect(session.document?.id).toBe("C");
    latest = { ...latest, runtimeId: "restarted-runtime", sequence: 1 };
    await act(async () => { Events.instances[0].ready(); });
    expect(opened).toHaveBeenCalledTimes(1);
    expect((opened.mock.calls[0][0] as CustomEvent<string>).detail).toBe("B");
  });

  it.each(["result", "error"])("ignores an old-runtime catchup %s after a live new-runtime focus", async (outcome) => {
    await mount();
    let resolve!: (value: Focus) => void;
    let reject!: (reason: Error) => void;
    const reading = new Promise<Focus>((yes, no) => { resolve = yes; reject = no; });
    vi.mocked(api.getFocus).mockImplementation((id) => id ? Promise.resolve(null) : reading);
    await act(async () => { Events.instances[0].ready(); });
    await act(async () => { Events.instances[0].focus({ runtimeId: "restarted-runtime", documentId: "A", nodeIds: ["A-node"], actor: "mcp", sequence: 1 }); });
    expect(session.selected).toEqual(["A-node"]);
    opened.mockClear();
    await act(async () => {
      if (outcome === "result") resolve({ runtimeId: "first-runtime", documentId: "B", nodeIds: ["B-node"], actor: "mcp", sequence: 99 });
      else reject(new Error("Old runtime disappeared"));
    });
    expect(opened).not.toHaveBeenCalled();
    expect(session.selected).toEqual(["A-node"]);
    expect(session.focusError).toBeNull();
  });

  it("ignores a catchup error after a newer ready read has succeeded", async () => {
    await mount();
    let reject!: (reason: Error) => void;
    vi.mocked(api.getFocus).mockReturnValueOnce(new Promise((_resolve, no) => { reject = no; }));
    await act(async () => { Events.instances[0].ready(); });
    vi.mocked(api.getFocus).mockResolvedValueOnce({ runtimeId: "restarted-runtime", documentId: "A", nodeIds: ["A-node"], actor: "mcp", sequence: 1 });
    await act(async () => { Events.instances[0].ready(); });
    await act(async () => { reject(new Error("Earlier read failed")); });
    expect(session.selected).toEqual(["A-node"]);
    expect(session.focusError).toBeNull();
  });
});
