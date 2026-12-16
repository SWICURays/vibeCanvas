// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { webcrypto, createHash } from "node:crypto";
import { emptyScene } from "../domain/scene.js";
import { makeNode, type DocumentView } from "../shared/types.js";
import { loadCanvasFonts, ensureDocumentFonts } from "./fonts.js";
import { installCanvasFontCatalog, installCanvasFontFace } from "../domain/fonts.js";

vi.mock("fontkit", () => ({ create: vi.fn(() => ({ variationAxes: { wght: {} } })) }));
vi.mock("../domain/fonts.js", async (original) => {
  const actual = await original<typeof import("../domain/fonts.js")>();
  return { ...actual, installCanvasFontCatalog: vi.fn(actual.installCanvasFontCatalog), installCanvasFontFace: vi.fn(actual.installCanvasFontFace) };
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe("font bootstrap failure boundary", () => {
  it("opens with bundled fonts when the server explicitly has no system fonts", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ faces: [] }) }));
    const load = vi.fn().mockResolvedValue([{}]);
    Object.defineProperty(document, "fonts", { configurable: true, value: { load, add: vi.fn() } });
    await loadCanvasFonts();
    expect(load).toHaveBeenCalledTimes(4);
    expect(installCanvasFontFace).not.toHaveBeenCalled();
    expect(installCanvasFontCatalog).toHaveBeenCalledWith([]);
  });

  it("does not open a canvas with unverified metrics on network failure or missing bundled font", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    await expect(loadCanvasFonts()).rejects.toThrow("registry could not be loaded");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ faces: [] }) }));
    Object.defineProperty(document, "fonts", { configurable: true, value: { load: vi.fn().mockResolvedValue([]), add: vi.fn() } });
    await expect(loadCanvasFonts()).rejects.toThrow("Bundled canvas fonts are missing");
  });

  it("times out without later installing a stale partial registry, and permits retry", async () => {
    vi.useFakeTimers();
    let resolveManifest!: (value: unknown) => void;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => new Promise((resolve) => { resolveManifest = resolve; })));
    Object.defineProperty(document, "fonts", { configurable: true, value: { load: vi.fn().mockResolvedValue([{}]), add: vi.fn() } });
    const loading = loadCanvasFonts(100);
    const rejected = expect(loading).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    resolveManifest({ ok: true, json: async () => ({ faces: [] }) });
    await vi.runAllTimersAsync();
    expect(installCanvasFontCatalog).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ faces: [] }) }));
    await expect(loadCanvasFonts()).resolves.toBeUndefined();
  });

  it("loads only document-used faces, verifies bytes and coalesces concurrent reads before projection", async () => {
    const id = `${"a".repeat(64)}-7`, unusedId = `${"b".repeat(64)}-0`;
    const bytes = new Uint8Array([1, 2, 3]);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const fetcher = vi.fn().mockImplementation(async (url: string) => url === "/api/fonts"
      ? { ok: true, json: async () => ({ faces: [{ id, family: "Avenir Next", weight: 400, minWeight: 400, maxWeight: 400 }, { id: unusedId, family: "Unused", weight: 700, minWeight: 700, maxWeight: 700 }] }) }
      : { ok: true, headers: new Headers({ "X-Canvas-Font-Sha256": sha }), arrayBuffer: async () => bytes.buffer });
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("crypto", webcrypto);
    const faceLoad = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("FontFace", class { load = faceLoad; constructor(readonly family: string, _bytes: unknown, readonly descriptors: unknown) {} });
    const add = vi.fn();
    Object.defineProperty(document, "fonts", { configurable: true, value: { load: vi.fn().mockResolvedValue([{}]), add } });
    await loadCanvasFonts();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const scene = emptyScene();
    scene.nodes.copy = makeNode({ id: "copy", name: "Copy", type: "Text", content: { text: "ÅÄÖ" }, style: { fontFamily: "Avenir Next", fontWeight: 400 } });
    scene.rootIds = ["copy"];
    const view = { scene } as DocumentView;
    await Promise.all([ensureDocumentFonts(view), ensureDocumentFonts(view)]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toBe(`/api/fonts/${id}`);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][0]).toMatchObject({ family: `CanvasFont-${id}`, descriptors: { weight: "400" } });
    expect(installCanvasFontFace).toHaveBeenCalledWith(id, expect.any(Object));
    await ensureDocumentFonts(view);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects corrupt font bytes without activating a mismatched metric engine, then allows retry", async () => {
    const id = `${"c".repeat(64)}-0`;
    installCanvasFontCatalog([{ id, family: "Corrupt face", weight: 400, minWeight: 400, maxWeight: 400 }]);
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, headers: new Headers({ "X-Canvas-Font-Sha256": "0".repeat(64) }), arrayBuffer: async () => new Uint8Array([3, 4]).buffer }));
    const scene = emptyScene();
    scene.nodes.copy = makeNode({ id: "copy", name: "Copy", type: "Text", style: { fontFamily: "Corrupt face" } });
    scene.rootIds = ["copy"];
    const view = { scene } as DocumentView;
    await expect(ensureDocumentFonts(view)).rejects.toThrow("changed during loading");
    await expect(ensureDocumentFonts(view)).rejects.toThrow("changed during loading");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(installCanvasFontFace).not.toHaveBeenCalled();
  });
});
