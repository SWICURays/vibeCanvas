// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applySceneOperations, emptyScene } from "../domain/scene.js";
import {
  makeConnector,
  makeNode,
  SCENE_SCHEMA_VERSION,
  type CanvasDocument,
} from "../shared/types.js";
import { CanvasSurface } from "./CanvasSurface.js";
import { useDocumentSession, type OperationPlan } from "./document-session.js";
import { useEditorSession } from "./editor-session.js";
import { NavigationPanel } from "./NavigationPanel.js";
import { CaptureWorkbench } from "./CaptureWorkbench.js";
import { api } from "./api.js";
import { prepareCaptureImport } from "./capture-import.js";
import {
  createClipboardPayload,
  serializeClipboardPayload,
} from "./clipboard.js";

vi.mock("./document-session.js", () => ({ useDocumentSession: vi.fn() }));
vi.mock("./api.js", () => ({ api: { getFocus: vi.fn(), setFocus: vi.fn() } }));
vi.mock("./capture-import.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareCaptureImport: vi.fn(),
}));
let root: Root;
let host: HTMLDivElement;
let session: ReturnType<typeof useEditorSession>;
const apply = vi.fn(async () => true);
let renderHarness: () => void;
class FocusEvents extends EventTarget {
  static instances: FocusEvents[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_url: string) {
    super();
    FocusEvents.instances.push(this);
  }
  close() {}
  focus(value: object) {
    this.dispatchEvent(
      new MessageEvent("focus", { data: JSON.stringify(value) }),
    );
  }
}

beforeEach(async () => {
  vi.clearAllMocks();
  FocusEvents.instances = [];
  vi.stubGlobal("EventSource", FocusEvents);
  vi.mocked(api.getFocus).mockResolvedValue(null);
  vi.mocked(api.setFocus).mockImplementation(async (documentId, nodeIds) => ({
    documentId,
    nodeIds,
    actor: "ui",
    runtimeId: "input-runtime",
    sequence: 1,
  }));
  vi.mocked(prepareCaptureImport).mockResolvedValue({
    id: "capture-draft",
    name: "Photographed flow.png",
    width: 120,
    height: 80,
    original: { mediaType: "image/png", dataBase64: "AA==" },
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
    toJSON() {},
  });
  Element.prototype.setPointerCapture = vi.fn();
  const scene = emptyScene();
  scene.nodes.node = makeNode({
    id: "node",
    type: "Shape",
    name: "Test node",
    x: 100,
    y: 100,
    width: 160,
    height: 80,
  });
  scene.nodes.other = makeNode({
    id: "other",
    type: "Shape",
    name: "Other node",
    x: 400,
    y: 100,
    width: 160,
    height: 80,
  });
  scene.rootIds = ["node", "other"];
  scene.connectors.edge = makeConnector({
    id: "edge",
    name: "Test edge",
    scopeId: null,
    start: { kind: "magnet", nodeId: "node", magnet: "east" },
    end: { kind: "magnet", nodeId: "other", magnet: "west" },
  });
  const document: CanvasDocument = {
    id: "input-test",
    name: "Input test",
    revision: 0,
    schemaVersion: SCENE_SCHEMA_VERSION,
    scene,
    undo: [],
    redo: [],
    createdAt: "now",
    updatedAt: "now",
  };
  vi.mocked(useDocumentSession).mockReturnValue({
    document,
    status: "Saved",
    error: null,
    loading: false,
    isSaving: false,
    connection: "connected",
    loadDocument: vi.fn(),
    retry: vi.fn(),
    apply,
    history: vi.fn(),
    exportFigure: vi.fn(),
    importCapture: vi.fn(),
    showStatus: vi.fn(),
    runDocumentCommand: vi.fn(),
  });
  host = window.document.createElement("div");
  window.document.body.append(host);
  root = createRoot(host);
  function Harness() {
    session = useEditorSession();
    return createElement(
      "div",
      null,
      createElement(
        "select",
        { "aria-label": "Platform" },
        createElement("option", null, "Shared"),
        createElement("option", null, "Web"),
      ),
      createElement("button", { id: "ordinary-button" }, "Ordinary control"),
      createElement(CanvasSurface, { session }),
      createElement(NavigationPanel, { session }),
      createElement(CaptureWorkbench, { session }),
    );
  }
  renderHarness = () => root.render(createElement(Harness));
  await act(async () => {
    root.render(createElement(Harness));
  });
  await act(async () => {
    session.selectLayer("node", false);
  });
});

describe("capture and navigation journeys", () => {
  // Regression guard while paste plans share the serialized document writer.
  // The mock controls only the predecessor's completion; real clipboard/domain
  // operations prove whether the queued plan can be applied to its latest scene.
  it.each([false, true])(
    "pastes into the current scene after a queued predecessor (selected parent deleted: %s)",
    async (deleteParent) => {
      const projection = useDocumentSession();
      let current = projection.document!;
      current.scene.nodes.node.type = "Frame";
      const payload = serializeClipboardPayload(
        createClipboardPayload(current, ["other"]),
      );
      let releasePredecessor!: () => void;
      const predecessor = new Promise<void>((resolve) => {
        releasePredecessor = resolve;
      });
      const queuedApply = vi.fn(async (plan: OperationPlan, _label: string) => {
        await predecessor;
        const operations = typeof plan === "function" ? plan(current) : plan;
        current = {
          ...current,
          revision: current.revision + 1,
          scene: applySceneOperations(current.scene, operations),
        };
        projection.document = current;
        renderHarness();
        return true;
      });
      projection.apply = queuedApply;
      vi.mocked(useDocumentSession).mockReturnValue(projection);
      await act(async () => renderHarness());
      expect(session.selected).toEqual(["node"]);
      let pasted!: Promise<void>;
      await act(async () => {
        pasted = session.pasteClipboard(payload);
      });
      expect(queuedApply).toHaveBeenCalledWith(
        expect.anything(),
        "Paste selection",
      );
      expect(Object.keys(current.scene.nodes)).toEqual(["node", "other"]);

      await act(async () => {
        if (deleteParent) {
          // This is the preceding cut committing while paste is still queued.
          // Keep the rendered document/selection stale until paste runs, exactly
          // the Cmd-X → immediate Cmd-V race that previously retained its parent.
          current = {
            ...current,
            revision: 1,
            scene: applySceneOperations(current.scene, [
              { kind: "delete", ids: ["node"] },
            ]),
          };
        }
        releasePredecessor();
        await pasted;
      });
      expect(projection.showStatus).not.toHaveBeenCalled();
      expect(session.selected).toHaveLength(1);
      const pastedId = session.selected[0];
      expect(pastedId).not.toBe("node");
      expect(pastedId).not.toBe("other");
      expect(current.scene.nodes[pastedId]).toMatchObject({
        name: "Other node",
        parentId: deleteParent ? null : "node",
      });
      expect(
        deleteParent ? current.scene.rootIds : current.scene.nodes.node.children,
      ).toContain(pastedId);
      expect(current.scene.nodes.other.name).toBe("Other node");
      expect(host.querySelector(`[data-node-id="${pastedId}"]`)).not.toBeNull();
    },
  );

  it("requires explicit PDF page choice, then saves the previewed page through the capture queue", async () => {
    const first = {
      id: "pdf-page-1",
      name: "Study pages.pdf",
      width: 120,
      height: 80,
      pageNumber: 1,
      pageCount: 2,
      original: { mediaType: "application/pdf" as const, dataBase64: "cGRm" },
      preview: {
        mediaType: "image/png" as const,
        dataBase64: "AA==",
        width: 240,
        height: 160,
      },
    };
    vi.mocked(prepareCaptureImport)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({
        ...first,
        id: "pdf-page-2",
        pageNumber: 2,
        width: 240,
        preview: { ...first.preview, width: 480 },
      });
    vi.mocked(useDocumentSession().importCapture).mockResolvedValue({
      document: useDocumentSession().document! as CanvasDocument,
    });
    await act(async () =>
      session.importCapture(
        new File(["pdf"], "Study pages.pdf", { type: "application/pdf" }),
      ),
    );
    expect(useDocumentSession().importCapture).not.toHaveBeenCalled();
    const picker = host.querySelector<HTMLSelectElement>(
      '[aria-label="PDF page to import"]',
    )!;
    expect(picker.options).toHaveLength(2);
    await act(async () => {
      picker.value = "2";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(prepareCaptureImport).toHaveBeenLastCalledWith(expect.any(File), 2);
    expect(
      host.querySelector('img[alt="Capture preview, PDF page 2"]'),
    ).not.toBeNull();
    const save = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Add to canvas",
    )!;
    await act(async () => save.click());
    expect(useDocumentSession().importCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        pageNumber: 2,
        original: first.original,
        preview: expect.objectContaining({ width: 480 }),
      }),
      expect.any(Object),
    );
    expect(session.captureDraft).toBeNull();
  });

  it("keeps a failed PDF page change visible and never imports the previous page under the new choice", async () => {
    const source = {
      id: "pdf-page",
      name: "Pages.pdf",
      width: 120,
      height: 80,
      pageNumber: 1,
      pageCount: 2,
      original: { mediaType: "application/pdf" as const, dataBase64: "cGRm" },
      preview: {
        mediaType: "image/png" as const,
        dataBase64: "AA==",
        width: 240,
        height: 160,
      },
    };
    vi.mocked(prepareCaptureImport)
      .mockResolvedValueOnce(source)
      .mockRejectedValueOnce(new Error("Page 2 could not be decoded"));
    await act(async () =>
      session.importCapture(
        new File(["pdf"], "Pages.pdf", { type: "application/pdf" }),
      ),
    );
    const picker = host.querySelector<HTMLSelectElement>(
      '[aria-label="PDF page to import"]',
    )!;
    await act(async () => {
      picker.value = "2";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Page 2 could not be decoded",
    );
    const save = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Add to canvas",
    )!;
    expect(save.disabled).toBe(true);
    expect(useDocumentSession().importCapture).not.toHaveBeenCalled();
  });

  it("searches canonical layer names and text, and exposes the matching command keyboard path", async () => {
    await act(async () => session.setNavigationOpen(true));
    const search = host.querySelector<HTMLInputElement>(
      '[aria-label="Search layers or text"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(search, "Other");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll(".navigation-result")).toHaveLength(1);
    expect(host.querySelector(".navigation-result strong")?.textContent).toBe(
      "Other node",
    );
    await act(async () =>
      (
        host.querySelector(".navigation-result > button") as HTMLButtonElement
      ).click(),
    );
    expect(session.selected).toEqual(["other"]);
    await act(async () => session.setCommandPaletteOpen(true));
    const command = host.querySelector<HTMLInputElement>(
      '[aria-label="Search commands"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(command, "Create frame");
      command.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      command.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(apply).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "create",
          node: expect.objectContaining({ type: "Frame" }),
        }),
      ]),
      "Create Frame",
    );
    expect(session.commandPaletteOpen).toBe(false);
  });

  it("minimap retains an independent connector and does not nudge nodes from its keyboard surface", async () => {
    const projection = useDocumentSession();
    projection.document!.scene.nodes = {};
    projection.document!.scene.rootIds = [];
    projection.document!.scene.connectors = {
      detached: makeConnector({
        id: "detached",
        name: "Standalone arrow",
        scopeId: null,
        start: { kind: "point", x: 50, y: 60 },
        end: { kind: "point", x: 240, y: 150 },
      }),
    };
    await act(async () => renderHarness());
    await act(async () =>
      (
        host.querySelector('[aria-label="Show minimap"]') as HTMLButtonElement
      ).click(),
    );
    const map = host.querySelector<SVGSVGElement>(
      '[aria-label="Navigate canvas minimap"]',
    )!;
    expect(map.querySelector(".minimap-edge")).not.toBeNull();
    apply.mockClear();
    await act(async () =>
      map.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(apply).not.toHaveBeenCalled();
  });

  it("opens an image paste for review, but leaves paste inside an input untouched", async () => {
    const file = new File(["png"], "Photographed flow.png", {
      type: "image/png",
    });
    const paste = () =>
      Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
        clipboardData: { files: [file], items: [], getData: () => "" },
      });
    const input = window.document.createElement("textarea");
    host.append(input);
    const native = paste();
    await act(async () => input.dispatchEvent(native));
    expect(native.defaultPrevented).toBe(false);
    expect(prepareCaptureImport).not.toHaveBeenCalled();
    const canvasPaste = paste();
    await act(async () => window.dispatchEvent(canvasPaste));
    expect(canvasPaste.defaultPrevented).toBe(true);
    expect(
      host.querySelector('dialog[open][aria-labelledby="capture-title"]'),
    ).not.toBeNull();
    expect(useDocumentSession().importCapture).not.toHaveBeenCalled();
    expect(session.captureDraft?.source.name).toBe("Photographed flow.png");
    await act(async () => session.cancelCapture());
    expect(session.captureDraft).toBeNull();
  });

  it("uses the same review path for file drops and rejects multiple files explicitly", async () => {
    const file = new File(["png"], "flow.png", { type: "image/png" });
    const target = host.querySelector('[data-testid="canvas"]')!;
    const drop = Object.assign(
      new Event("drop", { bubbles: true, cancelable: true }),
      { dataTransfer: { files: [file], types: ["Files"] } },
    );
    await act(async () => target.dispatchEvent(drop));
    expect(prepareCaptureImport).toHaveBeenCalledWith(file);
    expect(session.captureDraft).not.toBeNull();
    await act(async () => {
      session.cancelCapture();
      session.importCaptureFiles([file, file]);
    });
    expect(useDocumentSession().showStatus).toHaveBeenCalledWith(
      "Drop or paste one image or PDF at a time",
    );
    expect(session.captureDraft).toBeNull();
  });

  it("does not let an old file decode open a workbench in another document", async () => {
    let resolve!: (
      value: Awaited<ReturnType<typeof prepareCaptureImport>>,
    ) => void;
    vi.mocked(prepareCaptureImport).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    let pending!: Promise<void>;
    await act(async () => {
      pending = session.importCapture(new File(["x"], "old.png"));
    });
    const projection = useDocumentSession();
    vi.mocked(useDocumentSession).mockReturnValue({
      ...projection,
      document: { ...projection.document!, id: "another-document" },
    });
    await act(async () => renderHarness());
    await act(async () => {
      resolve({
        id: "old",
        name: "old.png",
        width: 10,
        height: 10,
        original: { mediaType: "image/png", dataBase64: "AA==" },
      });
      await pending;
    });
    expect(session.captureDraft).toBeNull();
  });

  it("fits selected nodes and routes native search/fit commands without writing the scene", async () => {
    apply.mockClear();
    await act(async () => session.fitSelection());
    expect(session.zoom).toBe(2.5);
    expect(session.pan).toEqual({ x: -50, y: -50 });
    await act(async () =>
      window.dispatchEvent(
        new CustomEvent("vibe-canvas-command", { detail: "search" }),
      ),
    );
    expect(session.navigationOpen).toBe(true);
    expect(window.document.activeElement?.getAttribute("aria-label")).toBe(
      "Search layers or text",
    );
    await act(async () =>
      window.dispatchEvent(
        new CustomEvent("vibe-canvas-command", { detail: "fit-all" }),
      ),
    );
    expect(session.zoom).toBeLessThan(2.5);
    expect(apply).not.toHaveBeenCalled();
  });

  it("creates review metadata and text through the document queue, with target identity", async () => {
    await act(async () =>
      session.addReview("uncertainty", "Confirm the direction of this arrow"),
    );
    const [plan, label] = apply.mock.calls.at(-1)! as unknown as [
      (
        document: CanvasDocument,
      ) => import("../shared/types.js").SceneOperation[],
      string,
    ];
    expect(label).toBe("Mark uncertainty");
    expect(
      plan(useDocumentSession().document as CanvasDocument)[0],
    ).toMatchObject({
      kind: "create",
      node: {
        content: { text: "Confirm the direction of this arrow" },
        review: { kind: "uncertainty", status: "open", targetNodeId: "node" },
      },
    });
  });

  it("follows explicit MCP focus without echoing it back, and can opt out", async () => {
    vi.mocked(api.setFocus).mockClear();
    const events = FocusEvents.instances[0];
    await act(async () =>
      events.focus({
        documentId: "input-test",
        nodeIds: ["other"],
        actor: "mcp",
        runtimeId: "input-runtime",
        sequence: 2,
      }),
    );
    expect(session.selected).toEqual(["other"]);
    expect(api.setFocus).not.toHaveBeenCalled();
    await act(async () =>
      events.focus({
        documentId: "input-test",
        nodeIds: ["node"],
        actor: "ui",
        runtimeId: "input-runtime",
        sequence: 3,
      }),
    );
    expect(session.selected).toEqual(["other"]);
    await act(async () => session.setFollowAgentFocus(false));
    await act(async () =>
      events.focus({
        documentId: "input-test",
        nodeIds: ["node"],
        actor: "mcp",
        runtimeId: "input-runtime",
        sequence: 4,
      }),
    );
    expect(session.selected).toEqual(["other"]);
    await act(async () => session.selectLayer("node", false));
    expect(api.setFocus).toHaveBeenCalledWith("input-test", ["node"]);
  });

  it("preserves an explicit cross-document focus through document reset", async () => {
    const opened = vi.fn();
    window.addEventListener("vibe-canvas-open", opened);
    await act(async () =>
      FocusEvents.instances[0].focus({
        documentId: "another-document",
        nodeIds: ["other"],
        actor: "mcp",
        runtimeId: "input-runtime",
        sequence: 2,
      }),
    );
    expect(opened).toHaveBeenCalled();
    const projection = useDocumentSession();
    vi.mocked(useDocumentSession).mockReturnValue({
      ...projection,
      document: { ...projection.document!, id: "another-document" },
    });
    await act(async () => renderHarness());
    expect(session.selected).toEqual(["other"]);
    window.removeEventListener("vibe-canvas-open", opened);
  });

  it("does not let an earlier focus read replace a newer human selection", async () => {
    await act(async () => session.setFollowAgentFocus(false));
    let resolve!: (value: Awaited<ReturnType<typeof api.getFocus>>) => void;
    vi.mocked(api.getFocus).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await act(async () => session.setFollowAgentFocus(true));
    await act(async () => session.selectLayer("other", false));
    await act(async () =>
      resolve({
        documentId: "input-test",
        nodeIds: ["node"],
        actor: "mcp",
        runtimeId: "input-runtime",
        sequence: 50,
      }),
    );
    expect(session.selected).toEqual(["other"]);
  });

  it("serializes shared human focus so slow requests cannot publish an older selection last", async () => {
    let resolve!: (value: Awaited<ReturnType<typeof api.setFocus>>) => void;
    vi.mocked(api.setFocus).mockClear();
    vi.mocked(api.setFocus).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await act(async () => session.selectLayer("other", false));
    await act(async () => session.selectLayer("node", false));
    expect(api.setFocus).toHaveBeenCalledTimes(1);
    await act(async () =>
      resolve({
        documentId: "input-test",
        nodeIds: ["other"],
        actor: "ui",
        runtimeId: "input-runtime",
        sequence: 3,
      }),
    );
    expect(api.setFocus).toHaveBeenCalledTimes(2);
    expect(api.setFocus).toHaveBeenLastCalledWith("input-test", ["node"]);
    expect(session.selected).toEqual(["node"]);
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function pointer(
  type: string,
  x: number,
  y: number,
  options: MouseEventInit = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    ...options,
  });
  Object.defineProperty(event, "pointerId", { value: 1 });
  return event;
}

// Mounted DOM regression controls for input ownership. Keep while this editor
// has global shortcuts and bubbling pointer gestures; pure geometry tests do
// not exercise native control targets or React event propagation.
describe("editor input ownership", () => {
  it("hides a connector with its hidden endpoint and restores it when visible", async () => {
    const source = vi.mocked(useDocumentSession).mock.results[0].value
      .document as CanvasDocument;
    expect(host.querySelector('[data-connector-id="edge"]')).not.toBeNull();
    source.scene.nodes.other.hidden = true;
    await act(async () => {
      session.selectLayer("other", false);
    });
    expect(host.querySelector('[data-node-id="other"]')).toBeNull();
    expect(host.querySelector('[data-connector-id="edge"]')).toBeNull();
    source.scene.nodes.other.hidden = false;
    await act(async () => {
      session.selectLayer("node", false);
    });
    expect(host.querySelector('[data-connector-id="edge"]')).not.toBeNull();
  });

  it("leaves select arrows and button Space to their controls while canvas arrows still nudge", async () => {
    const select = host.querySelector("select")!;
    const down = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      code: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      select.focus();
      select.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    const space = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      host.querySelector("#ordinary-button")!.dispatchEvent(space);
    });
    expect(space.defaultPrevented).toBe(false);
    expect(session.spaceHeld).toBe(false);
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(apply).toHaveBeenCalledWith(
      [{ kind: "move", ids: ["node"], dx: 0, dy: 1 }],
      "Nudge selection",
    );
  });

  it.each(["hand", "space", "alt"] as const)(
    "pans over a node with %s without submitting a node move",
    async (mode) => {
      if (mode === "hand")
        await act(async () => {
          session.chooseTool("hand");
        });
      if (mode === "space")
        await act(async () => {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: " ",
              code: "Space",
              bubbles: true,
            }),
          );
        });
      const node = host.querySelector('[data-node-id="node"]')!;
      const original = session.pan;
      await act(async () => {
        node.dispatchEvent(
          pointer("pointerdown", 160, 180, { altKey: mode === "alt" }),
        );
      });
      expect(session.drag?.kind).toBe("pan");
      await act(async () => {
        node.dispatchEvent(pointer("pointermove", 200, 210));
      });
      expect(session.pan).toEqual({ x: original.x + 40, y: original.y + 30 });
      await act(async () => {
        node.dispatchEvent(pointer("pointerup", 200, 210));
      });
      expect(apply).not.toHaveBeenCalled();
    },
  );

  it("still starts an ordinary selected-node move and cancels it without mutation", async () => {
    const node = host.querySelector('[data-node-id="node"]')!;
    await act(async () => {
      node.dispatchEvent(pointer("pointerdown", 160, 180));
    });
    expect(session.drag?.kind).toBe("move");
    await act(async () => {
      node.dispatchEvent(pointer("pointercancel", 200, 210));
    });
    expect(session.drag).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });

  it("projects an attached connector at the moving node before committing and restores on cancel", async () => {
    const node = host.querySelector<HTMLElement>('[data-node-id="node"]')!;
    const edge = host.querySelector(
      '[data-connector-id="edge"] .connector-stroke',
    )!;
    const originalPath = edge.getAttribute("d");
    await act(async () => {
      node.dispatchEvent(pointer("pointerdown", 160, 180));
    });
    await act(async () => {
      node.dispatchEvent(pointer("pointermove", 200, 230));
    });
    const left = Number.parseFloat(node.style.left);
    const top = Number.parseFloat(node.style.top);
    expect(left).not.toBe(100);
    expect(edge.getAttribute("d")).toMatch(
      new RegExp(`^M ${left + 160} ${top + 40}(?: |$)`),
    );
    expect(edge.getAttribute("d")).not.toBe(originalPath);
    expect(session.document!.scene.nodes.node.x).toBe(100);
    expect(apply).not.toHaveBeenCalled();
    await act(async () => {
      node.dispatchEvent(pointer("pointercancel", 200, 230));
    });
    expect(edge.getAttribute("d")).toBe(originalPath);
  });

  it("projects an attached connector with resize geometry before committing", async () => {
    const node = host.querySelector<HTMLElement>('[data-node-id="node"]')!;
    const edge = host.querySelector(
      '[data-connector-id="edge"] .connector-stroke',
    )!;
    const handle = host.querySelector('[data-testid="resize-handle-se"]')!;
    await act(async () => {
      handle.dispatchEvent(pointer("pointerdown", 250, 230));
    });
    await act(async () => {
      node.dispatchEvent(pointer("pointermove", 285, 250));
    });
    const x =
      Number.parseFloat(node.style.left) + Number.parseFloat(node.style.width);
    const y =
      Number.parseFloat(node.style.top) +
      Number.parseFloat(node.style.height) / 2;
    const [edgeX, edgeY] = edge
      .getAttribute("d")!
      .slice(2)
      .split(" ")
      .map(Number);
    expect(edgeX).toBeCloseTo(x);
    expect(edgeY).toBeCloseTo(y);
    expect(session.document!.scene.nodes.node.width).toBe(160);
    expect(apply).not.toHaveBeenCalled();
  });
});
